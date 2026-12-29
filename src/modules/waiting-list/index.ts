import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import { DEFAULT_OFFER_HOURS, placesPerTicket, type SeatStatus, soldOn, soldUntil } from "@/core/events";
import { type Locale } from "@/core/locale";
import { holdExpired, type OrderStatus, ticketLimit } from "@/core/orders";
import { type LocalizedText, resolveText } from "@/core/text";
import { nextInLine, offerUntil, type WaitingStatus, type WantedTickets } from "@/core/waiting-list";
import { db, lockRow, one, type Reader, type Tx } from "@/db";
import { event, order, orderLine, performance, performanceSeat, seat, waitingListEntry } from "@/db/schema";
import { recordChange } from "@/modules/audit";
import { frozenLayout } from "@/modules/events/frozen-layout";
import { liveStatus, placesOf, salesEnds, zonesNotForSale } from "@/modules/events/places";
import { listTicketTypes } from "@/modules/events/ticket-types";
import { queueEmail } from "@/modules/mail/send";
import { type Cart, holdSeats, setPlaces } from "@/modules/orders";
import { sellablePerformance } from "@/modules/orders/holds";
import { ORDER_TOKEN_PURPOSE, type SeatLabel, seatColumns, seatOf } from "@/modules/orders/shared";
import { getRegional } from "@/modules/organization/basics";
import { bestSeats } from "@/seating/best";
import { hashToken, newToken, seal, unsealOrNull } from "@/server/seal";
import { logger } from "@/server/logger";

// The waiting list of a sold-out date. The worker offers places that came free, one person at a time: an offer is a basket
// (src/modules/orders) that holds them for hours instead of minutes, so checking out and running out need nothing new. Until
// they are offered other buyers cannot take those places (src/modules/events/waiting.ts); the box office can.

const TOKEN_PURPOSE = "waiting-token";

type Entry = typeof waitingListEntry.$inferSelect;

/** What the mails say about the date, in the person's language. */
async function dateTexts(q: Reader, performanceId: string, locale: Locale) {
  const [found] = await q
    .select({ title: event.title, slug: event.slug, startsAt: performance.startsAt })
    .from(performance)
    .innerJoin(event, eq(event.id, performance.eventId))
    .where(eq(performance.id, performanceId));
  const { timezone: timeZone, defaultLocale } = await getRegional(q);
  const format = (at: Date) => new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "short", timeZone }).format(at);
  return { eventTitle: resolveText(found!.title, locale, defaultLocale), date: format(found!.startsAt), eventSlug: found!.slug, format };
}

export type JoinInput = {
  performanceId: string;
  firstName: string;
  lastName: string;
  email: string;
  locale: Locale;
  /** Numbered seats: how many. */
  quantity?: number;
  /** Without seats: of which ticket types. */
  tickets?: WantedTickets;
};

/** How many places these tickets take; refuses what could never be offered. */
async function wantedPlaces(
  tx: Tx,
  found: Awaited<ReturnType<typeof sellablePerformance>>,
  input: JoinInput,
  now: Date,
): Promise<{ quantity: number; tickets: WantedTickets }> {
  const tickets = (input.tickets ?? []).filter((t) => t.quantity > 0);
  let quantity = input.quantity ?? 0;
  if (found.performance.seatingPlanId === null) {
    const { timezone } = await getRegional(tx);
    const types = await listTicketTypes(found.event.id, tx);
    if (new Set(tickets.map((t) => t.ticketTypeId)).size !== tickets.length) throw new DomainError("ticket_type_not_found");
    quantity = 0;
    for (const wanted of tickets) {
      const type = types.find((t) => t.id === wanted.ticketTypeId);
      const sold = type && type.visibility === "public" && !type.passScan && !type.flexDates && soldOn(type, found.performance.id);
      if (!sold || soldUntil(type, found.performance, timezone) <= now) throw new DomainError("ticket_type_not_found");
      if (wanted.quantity > (type.maxPerOrder ?? Infinity) || wanted.quantity < (type.minPerOrder ?? 0)) {
        const message = wanted.quantity < (type.minPerOrder ?? 0) ? `min:${type.minPerOrder}` : `max:${type.maxPerOrder}`;
        throw new DomainError("ticket_type_limit", [{ path: type.id, message }]);
      }
      quantity += wanted.quantity * placesPerTicket(type);
    }
  }
  if (quantity < 1) throw new DomainError("no_seats_chosen");
  if (quantity > ticketLimit(found.event.maxTicketsPerOrder)) throw new DomainError("cart_full");
  return { quantity, tickets: found.performance.seatingPlanId === null ? tickets : [] };
}

/**
 * Puts someone on the list of a sold-out date and mails them the page of their place on it. Who is on it already gets that
 * mail again and stays where they were: the answer does not tell whether an address was known.
 */
export async function joinWaitingList(input: JoinInput, now = new Date()): Promise<void> {
  await db().transaction(async (tx) => {
    const found = await sellablePerformance(tx, input.performanceId, now);
    if (!found.event.settings.waitingList) throw new DomainError("waiting_list_closed");
    const { quantity, tickets } = await wantedPlaces(tx, found, input, now);
    // One at a time per date, so an address is on it once.
    await tx.select({ id: performance.id }).from(performance).where(eq(performance.id, input.performanceId)).for("no key update");
    const active = await tx
      .select()
      .from(waitingListEntry)
      .where(and(eq(waitingListEntry.performanceId, input.performanceId), inArray(waitingListEntry.status, ["waiting", "offered"])));
    let entry = active.find((e) => e.email === input.email);
    const [bought] = entry?.orderId
      ? await tx
          .select({ id: order.id })
          .from(order)
          .where(and(eq(order.id, entry.orderId), inArray(order.status, ["pending_payment", "confirmed"])))
      : [];
    if (!entry || bought) {
      const free = (await placesOf(tx, [found.performance], now)).get(input.performanceId)!.free;
      if (free >= quantity && !active.some((e) => e.status === "waiting")) throw new DomainError("waiting_list_closed");
      const token = newToken();
      const wanted = { firstName: input.firstName, lastName: input.lastName, locale: input.locale, quantity, tickets };
      entry = one(
        entry
          ? // Bought what was offered, and wants more: they start again at the end, with the page they have.
            await tx
              .update(waitingListEntry)
              .set({ ...wanted, status: "waiting", orderId: null, offeredAt: null, skippedAt: null, createdAt: sql`now()` })
              .where(eq(waitingListEntry.id, entry.id))
              .returning()
          : await tx
              .insert(waitingListEntry)
              .values({
                ...wanted,
                performanceId: input.performanceId,
                email: input.email,
                tokenHash: hashToken(token),
                tokenSealed: seal(token, TOKEN_PURPOSE),
              })
              .returning(),
      );
    }
    const token = unsealOrNull(entry.tokenSealed, TOKEN_PURPOSE) as string | null;
    if (!token) return;
    const { eventTitle, date } = await dateTexts(tx, input.performanceId, entry.locale);
    await queueEmail(
      {
        to: entry.email,
        template: "waitingJoined",
        locale: entry.locale,
        data: { firstName: entry.firstName, eventTitle, date, count: entry.quantity, token },
      },
      tx,
    );
  });
}

/** What became of a place on the list; `ordered` once they checked out. */
type Standing = Exclude<WaitingStatus, "offered"> | "offered" | "ordered";

function standingOf(entry: Pick<Entry, "status">, offer: { status: OrderStatus; expiresAt: Date | null } | null, now: Date): Standing {
  if (entry.status !== "offered") return entry.status;
  if (offer?.status === "pending_payment" || offer?.status === "confirmed") return "ordered";
  return offer?.status === "cart" && !holdExpired(offer.expiresAt, now) ? "offered" : "expired";
}

const withOffer = (q: Reader) =>
  q
    .select({ entry: waitingListEntry, offer: order, performance, event })
    .from(waitingListEntry)
    .innerJoin(performance, eq(performance.id, waitingListEntry.performanceId))
    .innerJoin(event, eq(event.id, performance.eventId))
    .leftJoin(order, eq(order.id, waitingListEntry.orderId));

export type WaitingPage = {
  eventTitle: LocalizedText;
  eventSlug: string;
  startsAt: Date;
  quantity: number;
  standing: Standing;
  /** Only with an offer: until when, and which seats. */
  offerUntil: Date | null;
  seats: NonNullable<SeatLabel>[];
};

/** What the personal link opens; null when it is unknown. */
export async function findWaiting(token: string, now = new Date()): Promise<WaitingPage | null> {
  const [row] = await withOffer(db()).where(eq(waitingListEntry.tokenHash, hashToken(token)));
  if (!row) return null;
  const standing = standingOf(row.entry, row.offer, now);
  const offered = standing === "offered";
  return {
    eventTitle: row.event.title,
    eventSlug: row.event.slug,
    startsAt: row.performance.startsAt,
    quantity: row.entry.quantity,
    standing,
    offerUntil: offered ? row.offer!.expiresAt : null,
    seats: offered ? await seatsOf(db(), row.offer!.id) : [],
  };
}

async function seatsOf(q: Reader, orderId: string): Promise<NonNullable<SeatLabel>[]> {
  const rows = await q
    .select({ ...seatColumns })
    .from(orderLine)
    .innerJoin(seat, eq(seat.id, orderLine.seatId))
    .where(eq(orderLine.orderId, orderId))
    .orderBy(asc(seat.sortOrder));
  return rows.map((s) => seatOf(s)!);
}

/** The basket with the offered places, to continue with in the browser that has this link. */
export async function openOffer(token: string, now = new Date()): Promise<{ cartToken: string; expiresAt: Date; eventSlug: string }> {
  const [row] = await withOffer(db()).where(eq(waitingListEntry.tokenHash, hashToken(token)));
  if (!row) throw new DomainError("waiting_list_not_found");
  const cartToken = row.offer?.accessTokenSealed && (unsealOrNull(row.offer.accessTokenSealed, ORDER_TOKEN_PURPOSE) as string | null);
  if (standingOf(row.entry, row.offer, now) !== "offered" || !cartToken) throw new DomainError("waiting_list_no_offer");
  return { cartToken, expiresAt: row.offer!.expiresAt!, eventSlug: row.event.slug };
}

/** Takes someone off the list; places offered to them go to the next. */
async function takeOff(tx: Tx, entry: Entry, now: Date) {
  if (entry.status !== "waiting" && entry.status !== "offered") return;
  if (entry.orderId) {
    const [offer] = await tx.select().from(order).where(eq(order.id, entry.orderId)).for("update");
    // They ordered: that is no longer up to the list.
    if (offer && standingOf(entry, offer, now) === "ordered") throw new DomainError("waiting_list_no_offer");
    if (offer?.status === "cart") await endHold(tx, offer.id, now);
  }
  await tx.update(waitingListEntry).set({ status: "left" }).where(eq(waitingListEntry.id, entry.id));
}

/** Over now: the job that ends baskets gives the places back. */
async function endHold(tx: Tx, orderId: string, now: Date) {
  await tx.update(order).set({ expiresAt: now }).where(eq(order.id, orderId));
  await tx
    .update(performanceSeat)
    .set({ holdExpiresAt: now })
    .where(and(eq(performanceSeat.orderId, orderId), eq(performanceSeat.status, "held")));
}

export async function leaveWaitingList(token: string, now = new Date()): Promise<void> {
  await db().transaction(async (tx) => {
    const [entry] = await tx
      .select()
      .from(waitingListEntry)
      .where(eq(waitingListEntry.tokenHash, hashToken(token)))
      .for("update");
    if (!entry) throw new DomainError("waiting_list_not_found");
    await takeOff(tx, entry, now);
  });
}

export async function removeFromWaitingList(id: string, actor: Actor, now = new Date()): Promise<void> {
  await db().transaction(async (tx) => {
    const entry = await lockRow(tx, waitingListEntry, id, "waiting_list_not_found");
    await takeOff(tx, entry, now);
    const { eventSlug } = await dateTexts(tx, entry.performanceId, entry.locale);
    await recordChange(tx, actor, {
      action: "waiting_list.remove",
      entity: { type: "performance", id: entry.performanceId, label: eventSlug },
      before: { quantity: entry.quantity, status: entry.status },
    });
  });
}

export type WaitingRow = Pick<Entry, "id" | "firstName" | "lastName" | "email" | "quantity" | "createdAt"> & {
  performanceId: string;
  startsAt: Date;
  standing: Standing;
  offerUntil: Date | null;
  orderId: string | null;
};

/** Everyone who is or was on a list of this event, by date and then as they came. */
export async function listWaiting(eventId: string, now = new Date()): Promise<WaitingRow[]> {
  const rows = await withOffer(db())
    .where(eq(performance.eventId, eventId))
    .orderBy(asc(performance.startsAt), asc(waitingListEntry.createdAt), asc(waitingListEntry.id));
  return rows.map(({ entry, offer, performance: p }) => {
    const standing = standingOf(entry, offer, now);
    const { id, firstName, lastName, email, quantity, createdAt } = entry;
    return {
      ...{ id, firstName, lastName, email, quantity, createdAt, standing },
      performanceId: p.id,
      startsAt: p.startsAt,
      offerUntil: standing === "offered" ? offer!.expiresAt : null,
      orderId: standing === "ordered" ? offer!.id : null,
    };
  });
}

/** Offers whose time is over: who had one hears it. */
async function endOffers(): Promise<number> {
  const over = await db()
    .select({ entry: waitingListEntry, number: order.number })
    .from(waitingListEntry)
    .leftJoin(order, eq(order.id, waitingListEntry.orderId))
    .where(and(eq(waitingListEntry.status, "offered"), sql`(${order.id} is null or ${order.status} in ('expired', 'cancelled'))`));
  for (const { entry, number } of over) {
    await db().transaction(async (tx) => {
      const ended = await tx
        .update(waitingListEntry)
        .set({ status: "expired" })
        .where(and(eq(waitingListEntry.id, entry.id), eq(waitingListEntry.status, "offered")))
        .returning({ id: waitingListEntry.id });
      // An order that was placed and not paid has its own mail.
      if (ended.length === 0 || number) return;
      const { eventTitle, date, eventSlug } = await dateTexts(tx, entry.performanceId, entry.locale);
      const data = { firstName: entry.firstName, eventTitle, date, eventSlug };
      await queueEmail({ to: entry.email, template: "waitingOver", locale: entry.locale, data }, tx);
    });
  }
  return over.length;
}

/** The free seats for an offer: next to each other when there are, else the first ones of the plan. */
async function seatsToOffer(p: typeof performance.$inferSelect, quantity: number, now: Date): Promise<string[]> {
  const rows = await db()
    .select({ key: seat.seatKey, zone: seat.zoneKey, status: liveStatus(now) })
    .from(performanceSeat)
    .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
    .where(eq(performanceSeat.performanceId, p.id))
    .orderBy(asc(seat.sortOrder), asc(seat.id));
  const offSale = (await zonesNotForSale(db(), [p.id])).get(p.id) ?? [];
  const free = rows.filter((r) => r.status === ("available" satisfies SeatStatus) && !offSale.includes(r.zone ?? "")).map((r) => r.key);
  const layout = p.seatingPlanVersionId ? await frozenLayout(db(), p.seatingPlanVersionId) : null;
  return (layout && bestSeats(layout, quantity, (key) => free.includes(key))) ?? free.slice(0, quantity);
}

/** Holds the places in a new basket, like the buyer would. */
async function holdFor(p: typeof performance.$inferSelect, entry: Entry, now: Date): Promise<string> {
  if (p.seatingPlanId !== null) {
    const seatKeys = await seatsToOffer(p, entry.quantity, now);
    // Some were sold since they were counted: nobody gets fewer than they asked for, they keep their turn.
    if (seatKeys.length < entry.quantity) throw new DomainError("seat_taken");
    return (await holdSeats({ token: null, performanceId: p.id, seatKeys, allowSingles: true, forWaiting: true }, now)).token!;
  }
  let token: string | null = null;
  try {
    for (const wanted of entry.tickets) {
      const cart: Cart = await setPlaces({ token, performanceId: p.id, ...wanted, forWaiting: true }, now);
      token = cart.token ?? token;
    }
  } catch (err) {
    if (token) await dropHold(token, now);
    throw err;
  }
  // Joined while the date had seats, so no ticket types were asked for.
  if (!token) throw new DomainError("ticket_type_not_found");
  return token;
}

const dropHold = (cartToken: string, now: Date) =>
  db().transaction(async (tx) => {
    const [cart] = await tx
      .select({ id: order.id })
      .from(order)
      .where(eq(order.accessTokenHash, hashToken(cartToken)))
      .for("update");
    if (cart) await endHold(tx, cart.id, now);
  });

/** Turns a basket into the offer of this person, and mails it. False when they went off the list meanwhile. */
async function sendOffer(entryId: string, cartToken: string, hours: number, salesEnd: Date, now: Date): Promise<boolean> {
  return db().transaction(async (tx) => {
    const entry = await lockRow(tx, waitingListEntry, entryId, "waiting_list_not_found");
    const [cart] = await tx
      .select()
      .from(order)
      .where(eq(order.accessTokenHash, hashToken(cartToken)))
      .for("update");
    if (entry.status !== "waiting") {
      await endHold(tx, cart!.id, now);
      return false;
    }
    const until = offerUntil(now, hours, salesEnd);
    await tx
      .update(order)
      .set({ expiresAt: until, locale: entry.locale, accessTokenSealed: seal(cartToken, ORDER_TOKEN_PURPOSE) })
      .where(eq(order.id, cart!.id));
    await tx
      .update(performanceSeat)
      .set({ holdExpiresAt: until })
      .where(and(eq(performanceSeat.orderId, cart!.id), eq(performanceSeat.status, "held")));
    await tx
      .update(waitingListEntry)
      .set({ status: "offered", orderId: cart!.id, offeredAt: now, skippedAt: null })
      .where(eq(waitingListEntry.id, entry.id));
    const token = unsealOrNull(entry.tokenSealed, TOKEN_PURPOSE) as string | null;
    if (token) {
      const { eventTitle, date, format } = await dateTexts(tx, entry.performanceId, entry.locale);
      const seats = await seatsOf(tx, cart!.id);
      const data = { firstName: entry.firstName, eventTitle, date, count: entry.quantity, token, until: format(until), seats };
      await queueEmail({ to: entry.email, template: "waitingOffer", locale: entry.locale, data }, tx);
    }
    return true;
  });
}

/**
 * Ends offers that ran out and offers what is free to who waits (the worker, every minute, after ending baskets). One date
 * after another, and on a date one person after another. Returns how many offers were made and ended.
 */
export async function offerFreePlaces(now = new Date()): Promise<{ offered: number; ended: number }> {
  const ended = await endOffers();
  const dates = await db()
    .selectDistinctOn([performance.id], { performance, event })
    .from(waitingListEntry)
    .innerJoin(performance, eq(performance.id, waitingListEntry.performanceId))
    .innerJoin(event, eq(event.id, performance.eventId))
    .where(and(eq(waitingListEntry.status, "waiting"), eq(performance.status, "scheduled"), eq(event.status, "published")))
    .orderBy(performance.id);
  let offered = 0;
  for (const { performance: p, event: e } of dates) {
    const salesUntil = (await salesEnds(db(), [p], now)).get(p.id)!;
    const closes = p.salesEndAt ?? e.salesEndAt;
    const salesEnd = closes && closes < salesUntil ? closes : salesUntil;
    if (salesEnd <= now) continue;
    let waiting = await db()
      .select()
      .from(waitingListEntry)
      .where(and(eq(waitingListEntry.performanceId, p.id), eq(waitingListEntry.status, "waiting")))
      .orderBy(asc(waitingListEntry.createdAt), asc(waitingListEntry.id));
    for (;;) {
      const free = (await placesOf(db(), [p], now)).get(p.id)!.free;
      const next = nextInLine(waiting, free);
      if (!next) break;
      waiting = waiting.filter((w) => w !== next);
      try {
        const cartToken = await holdFor(p, next, now);
        if (await sendOffer(next.id, cartToken, e.settings.offerHours ?? DEFAULT_OFFER_HOURS, salesEnd, now)) offered++;
      } catch (err) {
        const code = err instanceof DomainError ? err.code : null;
        if (code) logger.info({ code, performanceId: p.id }, "could not offer places to someone on the waiting list");
        else logger.error({ err, performanceId: p.id }, "offering places to someone on the waiting list failed");
        // Someone was faster (the box office): no reason to lose their turn. Not when a ticket type's own limit is full.
        const lost = code === "seat_taken" || (await placesOf(db(), [p], now)).get(p.id)!.free < next.quantity;
        if (lost) continue;
        await db()
          .update(waitingListEntry)
          .set({ skippedAt: now })
          .where(and(eq(waitingListEntry.id, next.id), isNull(waitingListEntry.skippedAt)));
      }
    }
  }
  return { offered, ended };
}

/** Lists of dates that are over are removed after this many days: nobody needs the names anymore. */
const WAITING_RETENTION_DAYS = 1;

export async function pruneWaitingLists(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - WAITING_RETENTION_DAYS * 24 * 3600_000);
  const old = db().select({ id: performance.id }).from(performance).where(lt(performance.startsAt, before));
  const gone = await db()
    .delete(waitingListEntry)
    .where(inArray(waitingListEntry.performanceId, old))
    .returning({ id: waitingListEntry.id });
  return gone.length;
}
