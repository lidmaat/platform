import { and, asc, eq, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { performanceSale } from "@/core/availability";
import { DomainError } from "@/core/errors";
import { priceInZone, type SeatStatus } from "@/core/events";
import {
  DEFAULT_SEAT_HOLD_MINUTES,
  holdDeadline,
  holdExpired,
  MAX_SEAT_HOLD_MINUTES,
  MIN_SEAT_HOLD_MINUTES,
  ticketLimit,
} from "@/core/orders";
import { db, one, type Reader, type Tx } from "@/db";
import { event, order, orderLine, organization, payment, performance, performanceSeat, seat, ticketType } from "@/db/schema";
import { type LocalizedText } from "@/core/text";
import { announcePlaces, announceSeatChanges } from "@/modules/events/live-seats";
import { lockSeats } from "@/modules/events/locks";
import { frozenLayout } from "@/modules/events/frozen-layout";
import { placesOfLine } from "@/modules/events/places";
import { singleSeatRule } from "@/seating/singles";
import { queueEmail } from "@/modules/mail/send";
import { announceOrder, hashToken, newToken } from "./shared";

// Holding seats in a basket (design doc 02 §2.9, design doc 05 §3). The first seat a buyer picks starts a
// basket with a timer; every further seat joins it and ends with it. Seats are claimed inside
// one transaction on locked rows: of two buyers who want the same seat exactly one wins, and
// a request that cannot get all its seats gets none.

type CartSeat = {
  lineId: string;
  performanceId: string;
  /** What the buyer's pages use in their addresses: the event's and the performance's slug. */
  eventSlug: string;
  performanceSlug: string;
  startsAt: Date;
  seatKey: string;
  /** "Row F, seat 12" is built from these by the page. */
  groupKind: string;
  groupLabel: string;
  label: string;
  zoneKey: string | null;
  ticketTypeId: string | null;
  unitPriceCents: number;
};

/** Places without a seat: a number of one ticket type at a performance (one line). */
type CartPlace = {
  lineId: string;
  performanceId: string;
  eventSlug: string;
  performanceSlug: string;
  startsAt: Date;
  ticketTypeId: string;
  ticketTypeName: LocalizedText;
  quantity: number;
  unitPriceCents: number;
};

export type Cart = {
  /** Only in the answer that creates the basket: the caller keeps it, we keep a hash. */
  token?: string;
  status: "cart";
  expiresAt: Date;
  seats: CartSeat[];
  places: CartPlace[];
  totalCents: number;
};

/** The hold time the organization chose, within bounds. */
export async function seatHoldMinutes(q: Reader = db()): Promise<number> {
  const [org] = await q.select({ settings: organization.settings }).from(organization).limit(1);
  const minutes = org?.settings.seatHoldMinutes ?? DEFAULT_SEAT_HOLD_MINUTES;
  return Math.min(MAX_SEAT_HOLD_MINUTES, Math.max(MIN_SEAT_HOLD_MINUTES, minutes));
}

/** The open basket with this token (locked), or null: unknown, over, or no longer a basket. */
export async function openCart(tx: Tx, token: string | null, now: Date) {
  if (!token) return null;
  const [row] = await tx
    .select()
    .from(order)
    .where(and(eq(order.accessTokenHash, hashToken(token)), eq(order.status, "cart")))
    .for("update");
  return row && !holdExpired(row.expiresAt, now) ? row : null;
}

/** A new basket with a full hold time. The caller gets the token, we keep its hash. */
export async function startCart(tx: Tx, now: Date) {
  const token = newToken();
  const cart = one(
    await tx
      .insert(order)
      .values({ accessTokenHash: hashToken(token), expiresAt: holdDeadline(now, await seatHoldMinutes(tx)) })
      .returning(),
  );
  return { cart, token };
}

/** One basket per event (design doc 05 §3). */
export async function refuseOtherEvent(tx: Tx, cartId: string, eventId: string): Promise<void> {
  const [other] = await tx
    .select({ eventId: performance.eventId })
    .from(orderLine)
    .innerJoin(performance, eq(performance.id, orderLine.performanceId))
    .where(eq(orderLine.orderId, cartId))
    .limit(1);
  if (other && other.eventId !== eventId) throw new DomainError("cart_other_event");
}

/**
 * A basket that holds nothing (the buyer gave every seat back) starts again with the next choice:
 * a full hold time from now, not what was left of the old one. A basket with tickets keeps its time.
 */
export async function restartIfEmpty(tx: Tx, cart: typeof order.$inferSelect, now: Date): Promise<typeof order.$inferSelect> {
  if ((await ticketsInCart(tx, cart.id)) > 0) return cart;
  return one(
    await tx
      .update(order)
      .set({ expiresAt: holdDeadline(now, await seatHoldMinutes(tx)) })
      .where(eq(order.id, cart.id))
      .returning(),
  );
}

/** What the basket holds, in a stable order. */
async function cartSeats(q: Reader, orderId: string): Promise<CartSeat[]> {
  const rows = await q
    .select({
      lineId: orderLine.id,
      performanceId: orderLine.performanceId,
      ticketTypeId: orderLine.ticketTypeId,
      unitPriceCents: orderLine.unitPriceCents,
      eventSlug: event.slug,
      performanceSlug: performance.slug,
      startsAt: performance.startsAt,
      seatKey: seat.seatKey,
      groupKind: seat.groupKind,
      groupLabel: seat.groupLabel,
      label: seat.label,
      zoneKey: seat.zoneKey,
    })
    .from(orderLine)
    .innerJoin(seat, eq(seat.id, orderLine.seatId))
    .innerJoin(performance, eq(performance.id, orderLine.performanceId))
    .innerJoin(event, eq(event.id, performance.eventId))
    .where(eq(orderLine.orderId, orderId))
    .orderBy(asc(orderLine.createdAt), asc(orderLine.id));
  return rows.map((r) => ({ ...r, performanceId: r.performanceId! }));
}

/** The places without a seat the basket holds, in a stable order. */
async function cartPlaces(q: Reader, orderId: string): Promise<CartPlace[]> {
  const rows = await q
    .select({
      lineId: orderLine.id,
      performanceId: orderLine.performanceId,
      ticketTypeId: orderLine.ticketTypeId,
      ticketTypeName: ticketType.name,
      quantity: orderLine.quantity,
      unitPriceCents: orderLine.unitPriceCents,
      eventSlug: event.slug,
      performanceSlug: performance.slug,
      startsAt: performance.startsAt,
    })
    .from(orderLine)
    .innerJoin(performance, eq(performance.id, orderLine.performanceId))
    .innerJoin(event, eq(event.id, performance.eventId))
    .innerJoin(ticketType, eq(ticketType.id, orderLine.ticketTypeId))
    .where(and(eq(orderLine.orderId, orderId), isNull(orderLine.seatId), eq(orderLine.kind, "ticket")))
    .orderBy(asc(orderLine.createdAt), asc(orderLine.id));
  return rows.map((r) => ({ ...r, performanceId: r.performanceId!, ticketTypeId: r.ticketTypeId! }));
}

/** How many tickets (seats and places) the basket holds. */
export async function ticketsInCart(q: Reader, orderId: string, exceptLine?: string): Promise<number> {
  const [row] = await q
    .select({ n: sql<number>`coalesce(sum(${orderLine.quantity}), 0)::int` })
    .from(orderLine)
    .where(and(eq(orderLine.orderId, orderId), eq(orderLine.kind, "ticket"), exceptLine ? ne(orderLine.id, exceptLine) : undefined));
  return row!.n;
}

export async function toCart(q: Reader, row: typeof order.$inferSelect, token?: string): Promise<Cart> {
  return {
    ...(token ? { token } : {}),
    status: "cart",
    expiresAt: row.expiresAt!,
    seats: await cartSeats(q, row.id),
    places: await cartPlaces(q, row.id),
    totalCents: row.totalCents,
  };
}

/** Totals follow the lines. */
export async function recalculate(tx: Tx, orderId: string) {
  await tx
    .update(order)
    .set({
      subtotalCents: sql`(select coalesce(sum(${orderLine.totalCents}), 0) from ${orderLine} where ${orderLine.orderId} = ${orderId})`,
      totalCents: sql`(select coalesce(sum(${orderLine.totalCents}), 0) from ${orderLine} where ${orderLine.orderId} = ${orderId})`,
    })
    .where(eq(order.id, orderId));
}

/** The rule of the performance's plan, or null when it does not apply: no plan, or the event turned it off. */
export async function singleSeatRuleOf(tx: Tx, versionId: string | null, enabled: boolean | undefined) {
  if (!versionId || enabled === false) return null;
  const layout = await frozenLayout(tx, versionId);
  return layout ? singleSeatRule(layout) : null;
}

/**
 * "No single seats": refuses a choice that leaves a free seat alone between taken seats, an aisle or
 * the end of a row, unless there is no better way to take that many seats (design doc 05 §4). The seats
 * left alone are in `errors`.
 */
export async function refuseSingleSeats(
  tx: Tx,
  rule: NonNullable<Awaited<ReturnType<typeof singleSeatRuleOf>>>,
  performanceId: string,
  keys: readonly string[],
  chosen: readonly { zoneKey: string | null }[],
  ownOrderId: string,
  now: Date,
) {
  const states = (only?: readonly string[]) =>
    tx
      .select({
        key: seat.seatKey,
        status: performanceSeat.status,
        holdExpiresAt: performanceSeat.holdExpiresAt,
        orderId: performanceSeat.orderId,
      })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      .where(
        and(
          eq(performanceSeat.performanceId, performanceId),
          // By (version, seat_key), like the lock in holdSeats: the few seats, not the hall.
          only
            ? and(
                eq(
                  seat.seatingPlanVersionId,
                  sql`(select ${performance.seatingPlanVersionId} from ${performance} where ${performance.id} = ${performanceId})`,
                ),
                inArray(seat.seatKey, [...only]),
              )
            : undefined,
        ),
      );
  const freeIn = (rows: Awaited<ReturnType<typeof states>>) =>
    new Set(rows.filter((r) => r.status === "available" || (r.status === "held" && holdExpired(r.holdExpiresAt, now))).map((r) => r.key));
  // Whether a seat is left alone depends on the seats up to two places from the choice: read only
  // those first. Most choices leave nobody alone, and then the rest of the hall does not matter.
  const near = rule.near(keys);
  const close = freeIn(await states([...new Set([...keys, ...near, ...rule.near([...keys, ...near])])]));
  const singles = rule.newSingles(keys, (key) => close.has(key));
  if (singles.length === 0) return;
  const rows = await states();
  const free = freeIn(rows);
  // The buyer builds one party: their seats here count with the new ones, and could be moved as a whole.
  const own = rows.filter((r) => r.status === "held" && r.orderId === ownOrderId && !free.has(r.key)).map((r) => r.key);
  const zones = new Set(chosen.map((s) => s.zoneKey));
  if (!rule.hasBetterChoice(keys.length + own.length, zones, (key) => free.has(key) || own.includes(key))) return;
  throw new DomainError(
    "single_seat",
    singles.map((key) => ({ path: key, message: "single" })),
  );
}

/** A performance a buyer may order from now, with its event; the errors say why not. */
export async function sellablePerformance(tx: Tx, performanceId: string, now: Date) {
  const [found] = await tx
    .select({ performance, event })
    .from(performance)
    .innerJoin(event, eq(event.id, performance.eventId))
    .where(eq(performance.id, performanceId));
  if (!found || (found.event.status !== "published" && found.event.status !== "closed") || found.event.visibility === "private") {
    throw new DomainError("performance_not_found");
  }
  if (performanceSale(found.performance, { ...found.event, status: found.event.status }, now) !== "open") {
    throw new DomainError("performance_not_on_sale");
  }
  return found;
}

export type HoldInput = {
  token: string | null;
  performanceId: string;
  seatKeys: readonly string[];
  /** The buyer saw the advice about single seats and chose anyway: it is advice, not a wall. */
  allowSingles?: boolean;
};

/**
 * Seats that change hands leave the basket that held them: its lines go. Only of the order that holds the seat now: an
 * earlier one that bought it and was cancelled keeps its line (and its tickets point at it).
 */
export async function dropHeldLines(
  tx: Tx,
  performanceId: string,
  seats: readonly { seatId: string; status: SeatStatus; orderId: string | null }[],
): Promise<void> {
  const held = seats.filter((s) => s.status === "held" && s.orderId);
  if (held.length === 0) return;
  const pairs = held.map((s) => sql`(${s.orderId}::uuid, ${s.seatId}::uuid)`);
  await tx
    .delete(orderLine)
    .where(
      and(eq(orderLine.performanceId, performanceId), sql`(${orderLine.orderId}, ${orderLine.seatId}) in (${sql.join(pairs, sql`, `)})`),
    );
}

/**
 * Holds seats of a performance for a buyer: starts a basket (without a valid `token`) or adds
 * to theirs. All or nothing: `seat_taken` when anyone was faster (nothing changes). A seat the
 * basket already holds is not "taken": re-holding it is a no-op that replaces its line, so a
 * buyer who refreshes and clicks their own seat before the basket was read back does not lose it.
 */
export async function holdSeats(input: HoldInput, now = new Date()): Promise<Cart> {
  const keys = [...new Set(input.seatKeys)];
  if (keys.length === 0) throw new DomainError("no_seats_chosen");
  return db().transaction(async (tx) => {
    const found = await sellablePerformance(tx, input.performanceId, now);
    // The basket before the seats, as everywhere (releasing seats, ending baskets, paying): the other
    // way round two requests on the same basket could deadlock.
    let cart: typeof order.$inferSelect | null = await openCart(tx, input.token, now);

    // "No single seats" (design doc 05 §4) reads the seats next to the choice too: lock those as well, so
    // two buyers cannot each leave the seat between them alone.
    const rule = await singleSeatRuleOf(tx, found.performance.seatingPlanVersionId, found.event.settings.preventSingleSeats);
    const lockKeys = rule ? [...new Set([...keys, ...rule.near(keys)])] : keys;

    // Lock the seats in a fixed order (by id): two requests for overlapping seats cannot deadlock.
    const locked = await tx
      .select({
        seatId: performanceSeat.seatId,
        key: seat.seatKey,
        zoneKey: seat.zoneKey,
        status: performanceSeat.status,
        holdExpiresAt: performanceSeat.holdExpiresAt,
        orderId: performanceSeat.orderId,
      })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      // The version as well: then Postgres finds the seats by (version, seat_key) instead of reading the whole hall.
      .where(
        and(
          eq(performanceSeat.performanceId, found.performance.id),
          found.performance.seatingPlanVersionId ? eq(seat.seatingPlanVersionId, found.performance.seatingPlanVersionId) : undefined,
          inArray(seat.seatKey, lockKeys),
        ),
      )
      .orderBy(asc(performanceSeat.seatId))
      .for("update", { of: [performanceSeat] });
    const seats = locked.filter((s) => keys.includes(s.key));
    if (seats.length !== keys.length) throw new DomainError("seat_not_found");

    // A seat this basket already holds is free to it: re-holding it (a click after a page refresh,
    // before the basket was read back) replaces its line instead of failing with `seat_taken`.
    const mine = (s: (typeof seats)[number]) => cart !== null && s.orderId === cart.id;
    const free = (s: (typeof seats)[number]) =>
      s.status === "available" || (s.status === "held" && (mine(s) || holdExpired(s.holdExpiresAt, now)));
    const taken = seats.filter((s) => !free(s));
    if (taken.length > 0)
      throw new DomainError(
        "seat_taken",
        taken.map((s) => ({ path: s.key, message: "taken" })),
      );

    // A ticket type to start from: the first public one that sells in the seat's zone.
    const types = await tx
      .select()
      .from(ticketType)
      .where(and(eq(ticketType.eventId, found.event.id), eq(ticketType.visibility, "public")))
      .orderBy(asc(ticketType.sortOrder), asc(ticketType.createdAt));
    const lines = seats.map((s) => {
      for (const t of types) {
        const price = priceInZone(t, s.zoneKey);
        if (price !== "unavailable") return { seat: s, type: t, price: price ?? 0 };
      }
      throw new DomainError("seat_not_for_sale", [{ path: s.key, message: "not_for_sale" }]);
    });

    let token: string | undefined;
    if (!cart) ({ cart, token } = await startCart(tx, now));
    else {
      cart = await restartIfEmpty(tx, cart, now);
      await refuseOtherEvent(tx, cart.id, found.event.id);
    }
    // Re-held seats are already counted in `held`: they replace their line, they do not add a ticket.
    const reheld = seats.filter((s) => s.status === "held" && mine(s));
    const freshKeys = keys.filter((k) => !reheld.some((s) => s.key === k));
    const held = { length: await ticketsInCart(tx, cart.id) };
    // The "no single seats" advice is about new seats; re-holding your own is never refused.
    if (rule && freshKeys.length > 0 && !input.allowSingles)
      await refuseSingleSeats(
        tx,
        rule,
        found.performance.id,
        freshKeys,
        seats.filter((s) => !mine(s)),
        cart.id,
        now,
      );
    if (held.length - reheld.length + lines.length > ticketLimit(found.event.maxTicketsPerOrder)) throw new DomainError("cart_full");

    await dropHeldLines(tx, found.performance.id, seats);
    await tx
      .update(performanceSeat)
      .set({ status: "held" satisfies SeatStatus, orderId: cart.id, holdExpiresAt: cart.expiresAt })
      .where(
        and(
          eq(performanceSeat.performanceId, found.performance.id),
          inArray(
            performanceSeat.seatId,
            seats.map((s) => s.seatId),
          ),
        ),
      );
    await tx.insert(orderLine).values(
      lines.map(({ seat: s, type, price }) => ({
        orderId: cart.id,
        performanceId: found.performance.id,
        ticketTypeId: type.id,
        seatId: s.seatId,
        unitPriceCents: price,
        totalCents: price,
      })),
    );
    await recalculate(tx, cart.id);
    await announceSeatChanges(tx, found.performance.id, Object.fromEntries(seats.map((s) => [s.key, "held" as const])), now);
    const [fresh] = await tx.select().from(order).where(eq(order.id, cart.id));
    return toCart(tx, fresh!, token);
  });
}

/** The basket with this token, or null when it is unknown or over. */
export async function getCart(token: string, now = new Date()): Promise<Cart | null> {
  const [row] = await db()
    .select()
    .from(order)
    .where(and(eq(order.accessTokenHash, hashToken(token)), eq(order.status, "cart")));
  return row && !holdExpired(row.expiresAt, now) ? toCart(db(), row) : null;
}

/** Whether this token opens a basket that is not over: without reading what it holds. */
export async function hasOpenCart(token: string, now = new Date()): Promise<boolean> {
  const [row] = await db()
    .select({ expiresAt: order.expiresAt })
    .from(order)
    .where(and(eq(order.accessTokenHash, hashToken(token)), eq(order.status, "cart")));
  return row !== undefined && !holdExpired(row.expiresAt, now);
}

/** Gives seats back: the buyer changed their mind. The timer of the basket does not change (an empty basket starts again on the next choice). */
export async function releaseSeats(token: string, performanceId: string, seatKeys: readonly string[], now = new Date()): Promise<Cart> {
  return db().transaction(async (tx) => {
    const cart = await openCart(tx, token, now);
    if (!cart) throw new DomainError("cart_not_found");
    const mine = await lockSeats(
      tx,
      and(
        eq(performanceSeat.performanceId, performanceId),
        eq(performanceSeat.orderId, cart.id),
        eq(performanceSeat.status, "held"),
        inArray(seat.seatKey, [...seatKeys]),
      ),
    );
    const ids = mine.map((s) => s.seatId);
    if (ids.length > 0) {
      await tx
        .delete(orderLine)
        .where(and(eq(orderLine.orderId, cart.id), eq(orderLine.performanceId, performanceId), inArray(orderLine.seatId, ids)));
      await tx
        .update(performanceSeat)
        .set({ status: "available", orderId: null, holdExpiresAt: null })
        .where(and(eq(performanceSeat.performanceId, performanceId), inArray(performanceSeat.seatId, ids)));
      await recalculate(tx, cart.id);
      await announceSeatChanges(tx, performanceId, Object.fromEntries(mine.map((s) => [s.key, "available" as const])), now);
    }
    const [fresh] = await tx.select().from(order).where(eq(order.id, cart.id));
    return toCart(tx, fresh!);
  });
}

/** Baskets ended in one transaction by `expireCarts`. */
export const EXPIRE_BATCH = 500;

/**
 * Ends the baskets and the orders waiting for payment whose time is over: their seats are free again and their lines are gone (a buyer who ordered is told by mail).
 * Returns how many baskets ended. A queue job runs it; buyers never wait for it, because a
 * seat of an over basket can be taken anyway (`holdSeats`). At most EXPIRE_BATCH at a time, so the
 * transaction (and the locks it holds) stays short after a big sale; the job calls it again while it is full.
 * Under FOR UPDATE SKIP LOCKED a LIMIT can return fewer than EXPIRE_BATCH rows while more expired
 * baskets remain: the queue job runs every minute and the loop repeats while a full batch returns,
 * and buyers never wait because `holdSeats` treats an expired hold as free.
 */
export async function expireCarts(now = new Date()): Promise<number> {
  return db().transaction(async (tx) => {
    const over = await tx
      .select({ id: order.id, status: order.status })
      .from(order)
      .where(and(inArray(order.status, ["cart", "pending_payment"]), lte(order.expiresAt, now)))
      .orderBy(asc(order.id))
      .limit(EXPIRE_BATCH)
      .for("update", { skipLocked: true });
    const ids = over.map((o) => o.id);
    if (ids.length === 0) return 0;
    const placeLines = await tx
      .select({ performanceId: orderLine.performanceId })
      .from(orderLine)
      .where(and(inArray(orderLine.orderId, ids), isNull(orderLine.seatId), eq(orderLine.kind, "ticket")));
    const freed = await lockSeats(tx, and(inArray(performanceSeat.orderId, ids), eq(performanceSeat.status, "held")));
    await tx
      .update(performanceSeat)
      .set({ status: "available", orderId: null, holdExpiresAt: null })
      .where(and(inArray(performanceSeat.orderId, ids), eq(performanceSeat.status, "held")));
    // What the buyer who did not pay is told, read before the lines go.
    const unpaid = over.filter((o) => o.status === "pending_payment").map((o) => o.id);
    const toTell =
      unpaid.length === 0
        ? []
        : await tx
            .selectDistinctOn([order.id], {
              id: order.id,
              locale: order.locale,
              email: order.buyerEmail,
              firstName: order.buyerFirstName,
              number: order.number,
              eventSlug: event.slug,
            })
            .from(order)
            .innerJoin(orderLine, eq(orderLine.orderId, order.id))
            .innerJoin(performance, eq(performance.id, orderLine.performanceId))
            .innerJoin(event, eq(event.id, performance.eventId))
            .where(inArray(order.id, unpaid))
            .orderBy(order.id);
    await tx.delete(orderLine).where(inArray(orderLine.orderId, ids));
    // A payment that was still open runs out with its order. The order's end is the payment's end plus the
    // grace (PAYMENT_GRACE_MS, set in startPayment), so the seats stay held a few minutes longer than the
    // payment runs: the provider may still be settling it.
    await tx
      .update(payment)
      .set({ status: "expired" })
      .where(and(inArray(payment.orderId, ids), inArray(payment.status, ["open", "pending"])));
    await tx.update(order).set({ status: "expired", subtotalCents: 0, totalCents: 0 }).where(inArray(order.id, ids));
    // A buyer may be looking at an order that was never paid: they hear it ran out.
    for (const o of over.filter((o) => o.status === "pending_payment")) await announceOrder(tx, o.id, "expired");
    for (const t of toTell) {
      if (!t.email || !t.firstName || !t.number) continue;
      await queueEmail(
        {
          to: t.email,
          template: "orderExpired",
          locale: t.locale,
          data: { firstName: t.firstName, number: t.number, eventSlug: t.eventSlug },
          orderId: t.id,
        },
        tx,
      );
    }
    const byPerformance = Map.groupBy(freed, (f) => f.performanceId);
    for (const [performanceId, seats] of [...byPerformance].sort(([a], [b]) => a.localeCompare(b))) {
      await announceSeatChanges(tx, performanceId, Object.fromEntries(seats.map((f) => [f.key, "available" as const])), now);
    }
    // After the lines are gone: the count of free places follows.
    const placed = [...new Set(placeLines.map((l) => l.performanceId!))].sort();
    for (const performanceId of placed) await announcePlaces(tx, performanceId, now);
    return ids.length;
  });
}

/**
 * How many tickets of a type are in other baskets (still running) and orders at a performance: what a
 * type's own cap for the performance (`maxPerPerformance`) counts. The caller holds the performance's lock.
 */
export async function ticketsOfTypeAtPerformance(
  q: Reader,
  performanceId: string,
  ticketTypeId: string,
  now: Date,
  exceptOrderId: string,
): Promise<number> {
  const [row] = await q
    .select({ n: sql<number>`coalesce(sum(${placesOfLine}), 0)::int` })
    .from(orderLine)
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(
      and(
        eq(orderLine.performanceId, performanceId),
        eq(orderLine.ticketTypeId, ticketTypeId),
        eq(orderLine.kind, "ticket"),
        sql`(${order.status} in ('pending_payment', 'confirmed') or (${order.status} = 'cart' and ${order.expiresAt} > ${now}))`,
        ne(order.id, exceptOrderId),
      ),
    );
  return row!.n;
}
