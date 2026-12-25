import { and, asc, eq, inArray, like, lte, sql } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import { type Locale } from "@/core/locale";
import { isRenewalBlock, renewalBlock, subscriptionStarted } from "@/core/subscriptions";
import { type LocalizedText, resolveText } from "@/core/text";
import { db, lockRow, type Reader, type Tx } from "@/db";
import { order, orderLine, performanceSeat, seat, subscription, subscriptionRenewal, ticket, ticketType } from "@/db/schema";
import { recordChange } from "@/modules/audit";
import { announceSeats } from "@/modules/events/live-seats";
import { lockSeats } from "@/modules/events/locks";
import { queueEmail } from "@/modules/mail/send";
import { getRegional } from "@/modules/organization/basics";
import { hashToken, newToken, seal, unsealOrNull } from "@/server/seal";
import { datesToSell, subscriptionDates } from "./read";

// Renewing: who had a seat in the previous subscription may keep it in the next one until a day the organization chooses.
// Until then their seats are blocked for them on all its dates (`renewalBlock`), and a personal link sells them those
// seats. After that day the seats that were not renewed are for sale.

const TOKEN_PURPOSE = "renewal-token";

export type SeatName = { seatKey: string; groupKind: string; groupLabel: string; label: string };
const seatName = { seatKey: seat.seatKey, groupKind: seat.groupKind, groupLabel: seat.groupLabel, label: seat.label };

/** Orders of the subscription with the seats they still have a ticket for. */
async function subscribers(q: Reader, subscriptionId: string) {
  const rows = await q
    .selectDistinct({
      orderId: order.id,
      number: order.number,
      confirmedAt: order.confirmedAt,
      firstName: order.buyerFirstName,
      lastName: order.buyerLastName,
      email: order.buyerEmail,
      locale: order.locale,
      ...seatName,
    })
    .from(ticket)
    .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .innerJoin(ticketType, eq(ticketType.id, ticket.ticketTypeId))
    .innerJoin(seat, eq(seat.id, ticket.seatId))
    .where(and(eq(ticketType.subscriptionId, subscriptionId), eq(ticket.status, "valid"), eq(order.status, "confirmed")))
    .orderBy(asc(order.confirmedAt), asc(order.id), asc(seat.seatKey));
  return [...Map.groupBy(rows, (r) => r.orderId).values()].map((own) => ({
    ...own[0]!,
    seats: own.map(({ seatKey, groupKind, groupLabel, label }): SeatName => ({ seatKey, groupKind, groupLabel, label })),
  }));
}

type Mailed = { firstName: string | null; email: string | null; locale: Locale; orderId: string };

async function mailLink(tx: Tx, s: { slug: string; name: LocalizedText }, until: Date, to: Mailed, token: string) {
  if (!to.email || !to.firstName) return false;
  const { timezone: timeZone, defaultLocale } = await getRegional(tx);
  await queueEmail(
    {
      to: to.email,
      template: "subscriptionRenewal",
      locale: to.locale,
      orderId: to.orderId,
      data: {
        firstName: to.firstName,
        subscription: resolveText(s.name, to.locale, defaultLocale),
        slug: s.slug,
        until: new Intl.DateTimeFormat(to.locale, { dateStyle: "full", timeStyle: "short", timeZone }).format(until),
        token,
      },
    },
    tx,
  );
  return true;
}

export type RenewalStart = {
  /** Subscribers who can keep seats, and how many seats. */
  renewals: number;
  seats: number;
  mailed: number;
  /** Seats that are not free on every date, so not kept: staff look at them. */
  missed: { orderId: string; number: string; buyerName: string; seats: SeatName[] }[];
};

/**
 * Lets the subscribers of `fromId` keep their seats in this subscription until `until`, and mails each of them their link.
 * Again with another day: only that changes, and who was missed gets another chance.
 */
export async function startRenewal(
  id: string,
  input: { fromId: string; until: Date },
  actor: Actor,
  now = new Date(),
): Promise<RenewalStart> {
  return db().transaction(async (tx) => {
    const row = await lockRow(tx, subscription, id, "subscription_not_found");
    if (row.status !== "published") throw new DomainError("subscription_not_on_sale");
    const all = (await subscriptionDates(tx, [id])).get(id) ?? [];
    const dates = datesToSell(all);
    const [from] = await tx.select().from(subscription).where(eq(subscription.id, input.fromId));
    if (
      !from ||
      from.id === id ||
      from.seatingPlanId !== row.seatingPlanId ||
      (row.renewsId !== null && row.renewsId !== from.id) ||
      input.until <= now ||
      input.until > dates[0]!.startsAt
    )
      throw new DomainError("renewal_invalid");
    await tx.update(subscription).set({ renewsId: from.id, renewUntil: input.until }).where(eq(subscription.id, id));

    const known = await tx
      .select({ orderId: subscriptionRenewal.previousOrderId })
      .from(subscriptionRenewal)
      .where(eq(subscriptionRenewal.subscriptionId, id));
    const people = (await subscribers(tx, from.id)).filter((p) => !known.some((k) => k.orderId === p.orderId));
    const result: RenewalStart = { renewals: 0, seats: 0, mailed: 0, missed: [] };
    if (people.length > 0) {
      const performanceIds = dates.map((d) => d.performanceId);
      const free = Map.groupBy(
        await lockSeats(
          tx,
          and(
            inArray(performanceSeat.performanceId, performanceIds),
            inArray(seat.seatingPlanVersionId, [...new Set(dates.map((d) => d.versionId))]),
            inArray(seat.seatKey, [...new Set(people.flatMap((p) => p.seats.map((s) => s.seatKey)))]),
            eq(performanceSeat.status, "available"),
          ),
        ),
        (s) => s.key,
      );
      const blocked: { performanceId: string; key: string; status: "blocked" }[] = [];
      for (const p of people) {
        const kept = p.seats.filter((s) => free.get(s.seatKey)?.length === dates.length);
        if (kept.length < p.seats.length) {
          const lost = p.seats.filter((s) => !kept.includes(s));
          const buyerName = `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim();
          result.missed.push({ orderId: p.orderId, number: p.number ?? "", buyerName, seats: lost });
        }
        if (kept.length === 0) continue;
        const token = newToken();
        const [renewal] = await tx
          .insert(subscriptionRenewal)
          .values({
            subscriptionId: id,
            previousOrderId: p.orderId,
            seatKeys: kept.map((s) => s.seatKey),
            tokenHash: hashToken(token),
            tokenSealed: seal(token, TOKEN_PURPOSE),
          })
          .returning();
        const rows = kept.flatMap((s) => free.get(s.seatKey)!);
        for (const s of kept) free.delete(s.seatKey);
        await tx
          .update(performanceSeat)
          .set({ status: "blocked", blockReason: renewalBlock(renewal!.id) })
          .where(
            and(
              inArray(performanceSeat.performanceId, performanceIds),
              inArray(performanceSeat.seatId, [...new Set(rows.map((s) => s.seatId))]),
            ),
          );
        blocked.push(...rows.map((s) => ({ performanceId: s.performanceId, key: s.key, status: "blocked" as const })));
        result.renewals += 1;
        result.seats += kept.length;
        if (await mailLink(tx, row, input.until, p, token)) result.mailed += 1;
      }
      await announceSeats(tx, blocked, now);
    }
    await recordChange(tx, actor, {
      action: "subscription.renewal_start",
      entity: { type: "subscription", id, label: row.slug },
      after: { from: from.slug, until: input.until.toISOString(), renewals: result.renewals, seatCount: result.seats },
    });
    return result;
  });
}

export type RenewalStatus = "open" | "ordering" | "renewed" | "over";
export type RenewalRow = {
  id: string;
  status: RenewalStatus;
  previousOrder: { id: string; number: string };
  buyerName: string;
  buyerEmail: string | null;
  seatKeys: string[];
  /** The order it became, once placed. */
  order: { id: string; number: string } | null;
  /** The secret of the personal link; null when it cannot be read anymore. */
  token: string | null;
};

function statusOf(r: { orderStatus: string | null; until: Date | null }, now: Date): RenewalStatus {
  if (r.orderStatus === "confirmed") return "renewed";
  if (r.orderStatus === "pending_payment") return "ordering";
  return r.until && r.until > now ? "open" : "over";
}

/** Where the basket or order made with the link stands; null when there is none. */
const nextOrder = sql<string | null>`(select o.status from "order" o where o.id = ${subscriptionRenewal.orderId})`;

/** Who may renew into this subscription, and how far they are. */
export async function listRenewals(subscriptionId: string, now = new Date()): Promise<RenewalRow[]> {
  const rows = await db()
    .select({
      renewal: subscriptionRenewal,
      until: subscription.renewUntil,
      number: order.number,
      firstName: order.buyerFirstName,
      lastName: order.buyerLastName,
      email: order.buyerEmail,
      orderStatus: nextOrder,
      orderNumber: sql<string | null>`(select o.number from "order" o where o.id = ${subscriptionRenewal.orderId})`,
    })
    .from(subscriptionRenewal)
    .innerJoin(subscription, eq(subscription.id, subscriptionRenewal.subscriptionId))
    .innerJoin(order, eq(order.id, subscriptionRenewal.previousOrderId))
    .where(eq(subscriptionRenewal.subscriptionId, subscriptionId))
    .orderBy(asc(order.buyerLastName), asc(order.buyerFirstName), asc(subscriptionRenewal.id));
  return rows.map((r) => ({
    id: r.renewal.id,
    status: statusOf(r, now),
    previousOrder: { id: r.renewal.previousOrderId, number: r.number ?? "" },
    buyerName: `${r.firstName ?? ""} ${r.lastName ?? ""}`.trim(),
    buyerEmail: r.email,
    seatKeys: r.renewal.seatKeys,
    order: r.renewal.orderId && r.orderNumber ? { id: r.renewal.orderId, number: r.orderNumber } : null,
    token: unsealOrNull(r.renewal.tokenSealed, TOKEN_PURPOSE) as string | null,
  }));
}

/** Mails everyone who has not renewed yet their link again. Returns how many. */
export async function remindRenewals(id: string, actor: Actor, now = new Date()): Promise<number> {
  return db().transaction(async (tx) => {
    const row = await lockRow(tx, subscription, id, "subscription_not_found");
    if (row.status !== "published" || !row.renewUntil || row.renewUntil <= now) throw new DomainError("renewal_closed");
    const open = await tx
      .select({
        sealed: subscriptionRenewal.tokenSealed,
        orderStatus: nextOrder,
        orderId: order.id,
        firstName: order.buyerFirstName,
        email: order.buyerEmail,
        locale: order.locale,
      })
      .from(subscriptionRenewal)
      .innerJoin(order, eq(order.id, subscriptionRenewal.previousOrderId))
      .where(eq(subscriptionRenewal.subscriptionId, id))
      .orderBy(asc(subscriptionRenewal.id));
    let mailed = 0;
    for (const r of open) {
      const token = unsealOrNull(r.sealed, TOKEN_PURPOSE) as string | null;
      if (token && statusOf({ ...r, until: row.renewUntil }, now) === "open" && (await mailLink(tx, row, row.renewUntil, r, token)))
        mailed += 1;
    }
    await recordChange(tx, actor, {
      action: "subscription.renewal_remind",
      entity: { type: "subscription", id, label: row.slug },
      after: { mails: mailed },
    });
    return mailed;
  });
}

/** What the personal link opens; `open` false when it is too late or was used. Null when the link is unknown. */
export async function findRenewal(slug: string, token: string, now = new Date(), q: Reader = db()) {
  const [found] = await q
    .select({ renewal: subscriptionRenewal, subscription, orderStatus: nextOrder })
    .from(subscriptionRenewal)
    .innerJoin(subscription, eq(subscription.id, subscriptionRenewal.subscriptionId))
    .where(and(eq(subscriptionRenewal.tokenHash, hashToken(token)), eq(subscription.slug, slug)));
  if (!found || found.subscription.status !== "published") return null;
  const dates = (await subscriptionDates(q, [found.subscription.id])).get(found.subscription.id) ?? [];
  const status = statusOf({ orderStatus: found.orderStatus, until: found.subscription.renewUntil }, now);
  return {
    ...found,
    dates,
    status: status === "open" && subscriptionStarted(dates, now) ? ("over" as const) : status,
  };
}

/** Frees the seats kept for a renewal whose last day is over (the worker, every minute). Returns how many. */
export async function releaseRenewals(now = new Date()): Promise<number> {
  const kept = await db()
    .selectDistinct({ reason: performanceSeat.blockReason })
    .from(performanceSeat)
    .where(like(performanceSeat.blockReason, "renewal:%"));
  if (kept.length === 0) return 0;
  const over = await db()
    .select({ id: subscriptionRenewal.id })
    .from(subscriptionRenewal)
    .innerJoin(subscription, eq(subscription.id, subscriptionRenewal.subscriptionId))
    .where(lte(subscription.renewUntil, now));
  const reasons = new Set(over.map((r) => renewalBlock(r.id)));
  const wanted = kept.flatMap(({ reason }) => (isRenewalBlock(reason) && reasons.has(reason!) ? [reason!] : []));
  if (wanted.length === 0) return 0;
  return db().transaction(async (tx) => {
    const mine = inArray(performanceSeat.blockReason, wanted);
    const blocked = await lockSeats(tx, and(mine, eq(performanceSeat.status, "blocked")));
    // One in a basket or an order that is being paid stays there, and is free after it when that runs out.
    await tx
      .update(performanceSeat)
      .set({ blockReason: null })
      .where(and(mine, eq(performanceSeat.status, "held")));
    await tx
      .update(performanceSeat)
      .set({ status: "available", blockReason: null })
      .where(and(mine, eq(performanceSeat.status, "blocked")));
    await announceSeats(
      tx,
      blocked.map((s) => ({ ...s, status: "available" as const })),
      now,
    );
    return blocked.length;
  });
}
