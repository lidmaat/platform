import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { performanceSale } from "@/core/availability";
import { DomainError } from "@/core/errors";
import { priceInZone, type SeatStatus, soldOn, soldUntil } from "@/core/events";
import { seatFree, ticketLimit } from "@/core/orders";
import { db, type Tx } from "@/db";
import { event, order, orderDiscount, orderLine, payment, performance, performanceSeat, seat, subscription, ticketType } from "@/db/schema";
import { announcePlaces, announceSeatChanges, announceSeats, freeSeats } from "@/modules/events/live-seats";
import { lockSeats } from "@/modules/events/locks";
import { keptForWaiting } from "@/modules/events/waiting";
import { frozenLayout } from "@/modules/events/frozen-layout";
import { datesOfLines, salesEnds } from "@/modules/events/places";
import { atCurrentPrice, listTicketTypes } from "@/modules/events/ticket-types";
import { singleSeatRule } from "@/seating/singles";
import { queueEmail } from "@/modules/mail/send";
import { getRegional } from "@/modules/organization";
import { announceOrder } from "./shared";
import {
  type Cart,
  endOfferTime,
  hasOfferTime,
  cartSubscriptionId,
  openCart,
  startCart,
  restartIfEmpty,
  refuseOtherEvent,
  ticketsInCart,
  recalculate,
  toCart,
} from "./cart";

// Holding seats in a basket (design doc 02 §2.9, design doc 05 §3). The first seat a buyer picks starts a
// basket with a timer; every further seat joins it and ends with it. Seats are claimed inside
// one transaction on locked rows: of two buyers who want the same seat exactly one wins, and
// a request that cannot get all its seats gets none.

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
        blockReason: performanceSeat.blockReason,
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
  const freeIn = (rows: Awaited<ReturnType<typeof states>>) => new Set(rows.filter((r) => seatFree(r, now)).map((r) => r.key));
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

/** A performance with its event, also when its sale is over: a buyer can still empty their basket of it. */
export async function anyPerformance(tx: Tx, performanceId: string) {
  const [found] = await tx
    .select({ performance, event })
    .from(performance)
    .innerJoin(event, eq(event.id, performance.eventId))
    .where(eq(performance.id, performanceId));
  if (!found) throw new DomainError("performance_not_found");
  return found;
}

/** A performance a buyer may order from now, with its event; the errors say why not. */
export async function sellablePerformance(tx: Tx, performanceId: string, now: Date) {
  const found = await anyPerformance(tx, performanceId);
  if ((found.event.status !== "published" && found.event.status !== "closed") || found.event.visibility === "private") {
    throw new DomainError("performance_not_found");
  }
  const salesUntil = (await salesEnds(tx, [found.performance], now)).get(performanceId);
  if (performanceSale({ ...found.performance, salesUntil }, { ...found.event, status: found.event.status }, now) !== "open") {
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
  /** An offer to someone on the waiting list, who these places are kept for. */
  forWaiting?: boolean;
};

/**
 * Seats that change hands leave the basket that held them: its lines go. Only of the order that holds the seat now: an
 * earlier one that bought it and was cancelled keeps its line (and its tickets point at it). An order that waits for
 * payment keeps them too, until it is ended: a payment that still comes in then finds a seat it lost (`stillHeld`).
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
      and(
        eq(orderLine.performanceId, performanceId),
        sql`(${orderLine.orderId}, ${orderLine.seatId}) in (${sql.join(pairs, sql`, `)})`,
        inArray(orderLine.orderId, tx.select({ id: order.id }).from(order).where(eq(order.status, "cart"))),
      ),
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

    // Adding to an offer changes the time of the seats it already has (endOfferTime): locked along with the new ones.
    const offered =
      cart && (await hasOfferTime(tx, cart, now)) ? and(eq(performanceSeat.orderId, cart.id), eq(performanceSeat.status, "held")) : null;

    // Lock the seats in a fixed order (by id): two requests for overlapping seats cannot deadlock.
    const locked = await tx
      .select({
        performanceId: performanceSeat.performanceId,
        seatId: performanceSeat.seatId,
        key: seat.seatKey,
        zoneKey: seat.zoneKey,
        status: performanceSeat.status,
        holdExpiresAt: performanceSeat.holdExpiresAt,
        orderId: performanceSeat.orderId,
        blockReason: performanceSeat.blockReason,
      })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      // The version as well: then Postgres finds the seats by (version, seat_key) instead of reading the whole hall.
      .where(
        or(
          and(
            eq(performanceSeat.performanceId, found.performance.id),
            found.performance.seatingPlanVersionId ? eq(seat.seatingPlanVersionId, found.performance.seatingPlanVersionId) : undefined,
            inArray(seat.seatKey, lockKeys),
          ),
          offered ?? undefined,
        ),
      )
      .orderBy(asc(performanceSeat.seatId), asc(performanceSeat.performanceId))
      .for("update", { of: [performanceSeat] });
    const seats = locked.filter((s) => s.performanceId === found.performance.id && keys.includes(s.key));
    if (seats.length !== keys.length) throw new DomainError("seat_not_found");

    // A seat this basket already holds is free to it: re-holding it (a click after a page refresh,
    // before the basket was read back) replaces its line instead of failing with `seat_taken`.
    const mine = (s: (typeof seats)[number]) => cart !== null && s.orderId === cart.id;
    const free = (s: (typeof seats)[number]) => seatFree(s, now) || (s.status === "held" && mine(s));
    const taken = seats.filter((s) => !free(s));
    if (taken.length > 0)
      throw new DomainError(
        "seat_taken",
        taken.map((s) => ({ path: s.key, message: "taken" })),
      );

    if (!input.forWaiting && seats.some((s) => !mine(s)) && (await keptForWaiting(tx, found.performance.id, now)))
      throw new DomainError(
        "seat_taken",
        keys.map((path) => ({ path, message: "taken" })),
      );

    // A ticket type to start from: the first public one that sells now on this date in the seat's zone.
    const { timezone } = await getRegional(tx);
    const types = (await atCurrentPrice(tx, await listTicketTypes(found.event.id, tx), now))
      .filter(
        (t) =>
          t.visibility === "public" &&
          t.flexDates === null &&
          soldOn(t, found.performance.id) &&
          soldUntil(t, found.performance, timezone) > now,
      )
      // One seat is no family yet: that ticket type is chosen at checkout, unless there is no other.
      .sort((a, b) => Number(a.persons > 1) - Number(b.persons > 1));
    const lines = seats.map((s) => {
      for (const t of types) {
        const price = priceInZone(t, s.zoneKey);
        if (price !== "unavailable") return { seat: s, type: t, price: Math.round((price ?? 0) / t.persons) };
      }
      throw new DomainError("seat_not_for_sale", [{ path: s.key, message: "not_for_sale" }]);
    });

    let token: string | undefined;
    if (!cart) ({ cart, token } = await startCart(tx, now));
    else {
      cart = await restartIfEmpty(tx, cart, now);
      await refuseOtherEvent(tx, cart.id, found.event.id);
      if (seats.some((s) => !mine(s))) cart = await endOfferTime(tx, cart, now);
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
    return toCart(tx, fresh!, token, now);
  });
}

/** Gives seats back: the buyer changed their mind. The timer of the basket does not change (an empty basket starts again on the next choice). */
export async function releaseSeats(token: string, performanceId: string, seatKeys: readonly string[], now = new Date()): Promise<Cart> {
  return db().transaction(async (tx) => {
    const cart = await openCart(tx, token, now);
    if (!cart) throw new DomainError("cart_not_found");
    // A seat of a subscription goes on all its dates at once (./subscriptions.ts).
    if (await cartSubscriptionId(tx, cart.id)) throw new DomainError("cart_other_event");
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
      const freed = await freeSeats(tx, and(eq(performanceSeat.performanceId, performanceId), inArray(performanceSeat.seatId, ids)));
      await recalculate(tx, cart.id);
      await announceSeats(tx, freed, now);
    }
    const [fresh] = await tx.select().from(order).where(eq(order.id, cart.id));
    return toCart(tx, fresh!, undefined, now);
  });
}

/** Empties the basket and ends it: the buyer does not want it any more. Nothing to do when there is none, or when it is an order by now. */
export async function emptyCart(token: string, now = new Date()): Promise<void> {
  await db().transaction(async (tx) => {
    const cart = await openCart(tx, token, now);
    if (cart) await endOrders(tx, [cart], now);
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
    if (over.length > 0) await endOrders(tx, over, now);
    return over.length;
  });
}

/** Ends these baskets and unpaid orders (locked by the caller): their seats are free, their lines gone, and who ordered hears it. */
async function endOrders(tx: Tx, over: readonly Pick<typeof order.$inferSelect, "id" | "status">[], now: Date): Promise<void> {
  const ids = over.map((o) => o.id);
  const placeLines = await tx
    .select({ performanceId: orderLine.performanceId, ticketTypeId: orderLine.ticketTypeId })
    .from(orderLine)
    .where(and(inArray(orderLine.orderId, ids), isNull(orderLine.seatId), eq(orderLine.kind, "ticket")));
  const freed = await freeSeats(tx, and(inArray(performanceSeat.orderId, ids), eq(performanceSeat.status, "held")));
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
            subscriptionSlug: subscription.slug,
          })
          .from(order)
          .innerJoin(orderLine, eq(orderLine.orderId, order.id))
          .innerJoin(performance, eq(performance.id, orderLine.performanceId))
          .innerJoin(event, eq(event.id, performance.eventId))
          .leftJoin(ticketType, eq(ticketType.id, orderLine.ticketTypeId))
          .leftJoin(subscription, eq(subscription.id, ticketType.subscriptionId))
          .where(inArray(order.id, unpaid))
          .orderBy(order.id);
  await tx.delete(orderLine).where(inArray(orderLine.orderId, ids));
  await tx.delete(orderDiscount).where(inArray(orderDiscount.orderId, ids));
  // A payment that was still open runs out with its order. The order's end is the payment's end plus the
  // grace (PAYMENT_GRACE_MS, set in startPayment), so the seats stay held a few minutes longer than the
  // payment runs: the provider may still be settling it.
  await tx
    .update(payment)
    .set({ status: "expired" })
    .where(and(inArray(payment.orderId, ids), inArray(payment.status, ["open", "pending"])));
  await tx.update(order).set({ status: "expired", subtotalCents: 0, discountCents: 0, totalCents: 0 }).where(inArray(order.id, ids));
  // A buyer may be looking at an order that was never paid: they hear it ran out.
  for (const o of over.filter((o) => o.status === "pending_payment")) await announceOrder(tx, o.id, "expired");
  for (const t of toTell) {
    if (!t.email || !t.firstName || !t.number) continue;
    await queueEmail(
      {
        to: t.email,
        template: "orderExpired",
        locale: t.locale,
        data: { firstName: t.firstName, number: t.number, eventSlug: t.eventSlug, subscriptionSlug: t.subscriptionSlug ?? undefined },
        orderId: t.id,
      },
      tx,
    );
  }
  await announceSeats(tx, freed, now);
  // After the lines are gone: the count of free places follows.
  for (const performanceId of await datesOfLines(tx, placeLines)) await announcePlaces(tx, performanceId, now);
}
