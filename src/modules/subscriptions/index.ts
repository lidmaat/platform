import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import { ticketTypeProblem, type TicketVisibility, type ZonePrices } from "@/core/events";
import { MAX_SUBSCRIPTION_DATES, MIN_SUBSCRIPTION_DATES, subscriptionStarted, type SubscriptionStatus } from "@/core/subscriptions";
import { type LocalizedText, resolveText, slugify, uniqueSlug } from "@/core/text";
import { ADVISORY_LOCKS, advisoryLock, db, lockRow, one, type Reader, type Tx } from "@/db";
import { event, orderLine, performance, seatingPlan, subscription, subscriptionPerformance, ticket, ticketType, venue } from "@/db/schema";
import { recordChange } from "@/modules/audit";
import { hasOrderLines } from "@/modules/events/places";
import { type EventZone, zonesOf } from "@/modules/events/seating";
import { subscriptionRates } from "@/modules/events/ticket-types";
import { getRegional } from "@/modules/organization/basics";
import { datesToSell, type SubscriptionDate, subscriptionDates, type SubscriptionRow } from "./read";

// Subscriptions ("abonnementen", page /dashboard/tickets/subscriptions): one numbered seat on a list of dates, for one
// price. Holding and selling them is in src/modules/orders/subscriptions.ts, keeping last season's seats in ./renewals.ts.

export { findRenewal, listRenewals, releaseRenewals, remindRenewals, startRenewal, type RenewalRow, type RenewalStart } from "./renewals";
export { findSubscriptionPage, listOpenSubscriptions, subscriptionUnavailable, type SubscriptionPage } from "./public";

/** A ticket type of a subscription: the price is for one seat on all dates together. */
export type SubscriptionRate = {
  id: string;
  name: LocalizedText;
  description: LocalizedText;
  priceCents: number;
  zonePrices: ZonePrices;
  visibility: TicketVisibility;
  requiresAttendeeName: boolean;
  buyerCanRename: boolean;
};

export type SubscriptionInput = {
  name: LocalizedText;
  description: LocalizedText;
  performanceIds: readonly string[];
  salesStartAt: Date | null;
  salesEndAt: Date | null;
  /** In the order buyers see them; without an id: a new one. */
  rates: readonly (Omit<SubscriptionRate, "id"> & { id?: string })[];
};

export type Subscription = Omit<SubscriptionInput, "performanceIds" | "rates"> & {
  id: string;
  slug: string;
  status: SubscriptionStatus;
  seatingPlanId: string;
  dates: SubscriptionDate[];
  rates: SubscriptionRate[];
  /** Seats sold: one per subscriber, however many dates. */
  sold: number;
  /** Someone ordered, holds seats or may renew: the dates are fixed. */
  locked: boolean;
  renewsId: string | null;
  renewUntil: Date | null;
};

const rateFields = (r: SubscriptionInput["rates"][number]) => ({
  name: r.name,
  description: r.description,
  priceCents: r.priceCents,
  zonePrices: r.zonePrices,
  visibility: r.visibility,
  requiresAttendeeName: r.requiresAttendeeName,
  buyerCanRename: r.buyerCanRename,
});

const ordered = (q: Reader, id: string) =>
  hasOrderLines(
    q,
    inArray(orderLine.ticketTypeId, q.select({ id: ticketType.id }).from(ticketType).where(eq(ticketType.subscriptionId, id))),
  );

/** How many seats of each of these subscriptions are sold. */
async function soldSeats(q: Reader, ids: readonly string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await q
    .select({
      id: ticketType.subscriptionId,
      n: sql<number>`count(distinct (${orderLine.orderId}, (select s.seat_key from seat s where s.id = ${ticket.seatId})))::int`,
    })
    .from(ticketType)
    .innerJoin(ticket, and(eq(ticket.ticketTypeId, ticketType.id), eq(ticket.status, "valid")))
    .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
    .where(inArray(ticketType.subscriptionId, [...ids]))
    .groupBy(ticketType.subscriptionId);
  return new Map(rows.map((r) => [r.id!, r.n]));
}

async function detail(q: Reader, row: SubscriptionRow): Promise<Subscription> {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    status: row.status,
    seatingPlanId: row.seatingPlanId,
    salesStartAt: row.salesStartAt,
    salesEndAt: row.salesEndAt,
    renewsId: row.renewsId,
    renewUntil: row.renewUntil,
    dates: (await subscriptionDates(q, [row.id])).get(row.id) ?? [],
    rates: (await subscriptionRates(row.id, q)).map((r) => ({ id: r.id, ...rateFields({ ...r, priceCents: r.priceCents! }) })),
    sold: (await soldSeats(q, [row.id])).get(row.id) ?? 0,
    locked: row.renewsId !== null || (await ordered(q, row.id)),
  };
}

export type SubscriptionSummary = Pick<SubscriptionRow, "id" | "slug" | "name" | "status" | "seatingPlanId"> & {
  dates: number;
  firstStartsAt: Date | null;
  lastStartsAt: Date | null;
  sold: number;
};

/** Newest first. */
export async function listSubscriptions(): Promise<SubscriptionSummary[]> {
  const rows = await db().select().from(subscription).orderBy(desc(subscription.createdAt));
  const ids = rows.map((r) => r.id);
  const [dates, sold] = await Promise.all([subscriptionDates(db(), ids), soldSeats(db(), ids)]);
  return rows.map((r) => {
    const own = dates.get(r.id) ?? [];
    return {
      id: r.id,
      slug: r.slug,
      name: r.name,
      status: r.status,
      seatingPlanId: r.seatingPlanId,
      dates: own.length,
      firstStartsAt: own[0]?.startsAt ?? null,
      lastStartsAt: own.at(-1)?.startsAt ?? null,
      sold: sold.get(r.id) ?? 0,
    };
  });
}

export async function getSubscription(by: { id: string } | { slug: string }): Promise<Subscription | null> {
  const [row] = await db()
    .select()
    .from(subscription)
    .where("id" in by ? eq(subscription.id, by.id) : eq(subscription.slug, by.slug));
  return row ? detail(db(), row) : null;
}

/** The dates a subscription can have: with numbered seats, still to come. By plan, with the zones to set prices for. */
export async function subscriptionChoices(now = new Date()) {
  const rows = await db()
    .select({
      performanceId: performance.id,
      startsAt: performance.startsAt,
      eventTitle: event.title,
      eventStatus: event.status,
      venueName: venue.name,
      planName: seatingPlan.name,
      seatingPlanId: seatingPlan.id,
      seatingPlanVersionId: performance.seatingPlanVersionId,
    })
    .from(performance)
    .innerJoin(event, eq(event.id, performance.eventId))
    .innerJoin(seatingPlan, eq(seatingPlan.id, performance.seatingPlanId))
    .innerJoin(venue, eq(venue.id, seatingPlan.venueId))
    .where(and(eq(performance.status, "scheduled"), sql`${performance.startsAt} > ${now}`, sql`${event.status} <> 'archived'`))
    .orderBy(asc(performance.startsAt), asc(performance.id));
  return Promise.all(
    [...Map.groupBy(rows, (r) => r.seatingPlanId)].map(async ([id, own]) => ({
      id,
      name: `${own[0]!.venueName} — ${own[0]!.planName}`,
      zones: await zonesOf(own),
      dates: own.map((r) => ({
        performanceId: r.performanceId,
        startsAt: r.startsAt,
        eventTitle: r.eventTitle,
        draft: r.eventStatus === "draft",
      })),
    })),
  );
}
export type SubscriptionChoices = Awaited<ReturnType<typeof subscriptionChoices>>;

/** The price zones of a subscription, by the plans of its dates. */
export async function subscriptionZones(id: string): Promise<EventZone[]> {
  const rows = await db()
    .select({ seatingPlanId: performance.seatingPlanId, seatingPlanVersionId: performance.seatingPlanVersionId })
    .from(subscriptionPerformance)
    .innerJoin(performance, eq(performance.id, subscriptionPerformance.performanceId))
    .where(eq(subscriptionPerformance.subscriptionId, id));
  return zonesOf(rows);
}

function checkInput(input: Partial<SubscriptionInput>) {
  if (input.salesStartAt && input.salesEndAt && input.salesEndAt <= input.salesStartAt) throw new DomainError("subscription_period");
  for (const r of input.rates ?? []) {
    const problem = ticketTypeProblem({ ...r, pricing: "fixed", minPerOrder: null, maxPerOrder: null, maxPerPerformance: null });
    if (problem) throw new DomainError(problem);
  }
}

/** The one plan of these dates. */
async function planOfDates(tx: Tx, performanceIds: readonly string[]): Promise<string> {
  // Shared: their plan does not change while they are put in (`refuseInSubscription` sees them after).
  const rows = await tx
    .select({ id: performance.id, planId: performance.seatingPlanId })
    .from(performance)
    .where(inArray(performance.id, [...performanceIds]))
    .orderBy(asc(performance.id))
    .for("share");
  const planId = rows[0]?.planId;
  const fits = performanceIds.length >= MIN_SUBSCRIPTION_DATES && performanceIds.length <= MAX_SUBSCRIPTION_DATES;
  if (!fits || rows.length !== performanceIds.length || !planId || rows.some((r) => r.planId !== planId))
    throw new DomainError("subscription_dates_invalid");
  return planId;
}

async function saveDates(tx: Tx, id: string, performanceIds: readonly string[]) {
  await tx.delete(subscriptionPerformance).where(eq(subscriptionPerformance.subscriptionId, id));
  await tx.insert(subscriptionPerformance).values(performanceIds.map((performanceId) => ({ subscriptionId: id, performanceId })));
}

async function saveRates(tx: Tx, id: string, rates: SubscriptionInput["rates"]) {
  const current = (await subscriptionRates(id, tx)).map((r) => r.id);
  const kept = rates.flatMap((r) => (r.id ? [r.id] : []));
  if (new Set(kept).size !== kept.length || !kept.every((k) => current.includes(k))) throw new DomainError("ticket_type_not_found");
  const removed = current.filter((c) => !kept.includes(c));
  if (removed.length) {
    if (await hasOrderLines(tx, inArray(orderLine.ticketTypeId, removed))) throw new DomainError("subscription_has_orders");
    await tx.delete(ticketType).where(inArray(ticketType.id, removed));
  }
  for (const [sortOrder, rate] of rates.entries()) {
    const values = { ...rateFields(rate), sortOrder };
    if (rate.id) await tx.update(ticketType).set(values).where(eq(ticketType.id, rate.id));
    else await tx.insert(ticketType).values({ ...values, pricing: "fixed", subscriptionId: id });
  }
}

const auditable = (s: Subscription) => ({
  name: s.name,
  description: s.description,
  status: s.status,
  salesStartAt: s.salesStartAt?.toISOString() ?? null,
  salesEndAt: s.salesEndAt?.toISOString() ?? null,
  dates: s.dates.map((d) => `${d.eventSlug}/${d.performanceSlug}`),
  rates: s.rates.map((r) => ({ name: r.name, priceCents: r.priceCents, zonePrices: r.zonePrices })),
});

export async function createSubscription(input: SubscriptionInput, actor: Actor): Promise<Subscription> {
  checkInput(input);
  return db().transaction(async (tx) => {
    await advisoryLock(tx, ADVISORY_LOCKS.subscriptionSlug);
    const { defaultLocale: locale } = await getRegional(tx);
    // "new" is the page that adds one.
    const taken = new Set(["new", ...(await tx.select({ slug: subscription.slug }).from(subscription)).map((r) => r.slug)]);
    const row = one(
      await tx
        .insert(subscription)
        .values({
          slug: uniqueSlug(slugify(resolveText(input.name, locale, locale)), taken, "abonnement"),
          name: input.name,
          description: input.description,
          seatingPlanId: await planOfDates(tx, input.performanceIds),
          salesStartAt: input.salesStartAt,
          salesEndAt: input.salesEndAt,
        })
        .returning(),
    );
    await saveDates(tx, row.id, input.performanceIds);
    await saveRates(tx, row.id, input.rates);
    const created = await detail(tx, row);
    await recordChange(tx, actor, {
      action: "subscription.create",
      entity: { type: "subscription", id: row.id, label: row.slug },
      after: auditable(created),
    });
    return created;
  });
}

/** Changes the given fields; the web address stays. The dates only while nobody has a seat on them. */
export async function updateSubscription(
  id: string,
  patch: Partial<SubscriptionInput & { status: SubscriptionStatus }>,
  actor: Actor,
  now = new Date(),
): Promise<Subscription> {
  return db().transaction(async (tx) => {
    // Whoever is holding seats of it shares this row: they are done, or they wait and see the change.
    const row = await lockRow(tx, subscription, id, "subscription_not_found");
    const before = await detail(tx, row);
    const { performanceIds, rates, status, ...fields } = patch;
    checkInput({ salesStartAt: row.salesStartAt, salesEndAt: row.salesEndAt, ...patch });
    let { seatingPlanId } = row;
    let datesChanged = false;
    if (performanceIds) {
      const current = new Set(before.dates.map((d) => d.performanceId));
      const same = performanceIds.length === current.size && performanceIds.every((p) => current.has(p));
      if (!same) {
        if (before.locked) throw new DomainError("subscription_has_orders");
        seatingPlanId = await planOfDates(tx, performanceIds);
        await saveDates(tx, id, performanceIds);
        datesChanged = true;
      }
    }
    if (rates) await saveRates(tx, id, rates);
    const saved = one(
      await tx
        .update(subscription)
        .set({ ...fields, seatingPlanId, status: status ?? row.status, updatedAt: new Date() })
        .where(eq(subscription.id, id))
        .returning(),
    );
    const after = await detail(tx, saved);
    if (after.status === "draft" && row.status !== "draft" && before.locked) throw new DomainError("subscription_has_orders");
    if (after.status === "published" && (row.status !== "published" || datesChanged || after.rates.length === 0)) checkReady(after, now);
    await recordChange(tx, actor, {
      action: "subscription.update",
      entity: { type: "subscription", id, label: row.slug },
      before: auditable(before),
      after: auditable(after),
    });
    return after;
  });
}

function checkReady(s: Subscription, now: Date) {
  try {
    datesToSell(s.dates);
  } catch {
    throw new DomainError("subscription_not_ready");
  }
  // One that is on sale already may have started: its texts and rates can still be corrected.
  if (s.rates.length === 0 || (!s.locked && subscriptionStarted(s.dates, now))) throw new DomainError("subscription_not_ready");
}

export async function deleteSubscription(id: string, actor: Actor): Promise<void> {
  await db().transaction(async (tx) => {
    const row = await lockRow(tx, subscription, id, "subscription_not_found");
    const current = await detail(tx, row);
    if (current.locked) throw new DomainError("subscription_has_orders");
    await tx.delete(subscription).where(eq(subscription.id, id));
    await recordChange(tx, actor, {
      action: "subscription.delete",
      entity: { type: "subscription", id, label: row.slug },
      before: auditable(current),
    });
  });
}
