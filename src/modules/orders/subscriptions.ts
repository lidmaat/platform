import { and, asc, eq, gt, inArray, ne, or } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { priceInZone, type SeatStatus } from "@/core/events";
import { holdExpired, seatFree, ticketLimit } from "@/core/orders";
import { splitCents } from "@/core/money";
import { renewalBlock, subscriptionSale, subscriptionStarted } from "@/core/subscriptions";
import { type LocalizedText } from "@/core/text";
import { db, type Tx } from "@/db";
import { order, orderLine, performance, performanceSeat, seat, subscription, subscriptionRenewal } from "@/db/schema";
import { announceSeats, freeSeats } from "@/modules/events/live-seats";
import { subscriptionRates, type TicketType } from "@/modules/events/ticket-types";
import { findRenewal } from "@/modules/subscriptions";
import { datesToSell, subscriptionDates } from "@/modules/subscriptions/read";
import { hashToken } from "@/server/seal";
import { type Cart, openCart, recalculate, restartIfEmpty, startCart, toCart } from "./cart";
import { dropHeldLines } from "./holds";

// Subscriptions in a basket and an order: a seat is taken on all dates in one transaction, or on none. Every date has its
// own order line (its share of the price), so everything after the sale treats it as an ordinary ticket.

type SellDate = ReturnType<typeof datesToSell>[number];

/** The subscription with what it sells now. Its row is shared: staff changing its dates or rates wait for this sale. */
async function forSale(tx: Tx, id: string) {
  const [row] = await tx.select().from(subscription).where(eq(subscription.id, id)).for("share");
  if (!row || row.status === "draft") throw new DomainError("subscription_not_found");
  const all = (await subscriptionDates(tx, [id])).get(id) ?? [];
  // Cancelling a date waits for this sale, or this sale sees the cancel.
  const locked = await tx
    .select({ id: performance.id, status: performance.status })
    .from(performance)
    .where(
      inArray(
        performance.id,
        all.map((d) => d.performanceId),
      ),
    )
    .orderBy(asc(performance.id))
    .for("share");
  const dates = datesToSell(all.map((d) => ({ ...d, status: locked.find((l) => l.id === d.performanceId)!.status })));
  return { row, dates, rates: await subscriptionRates(id, tx) };
}

type LockedSeat = Awaited<ReturnType<typeof lockOnDates>>[number];

/** The seats with these keys on the dates (and those of `ownOrderId`), locked in the order everyone takes them. */
const lockOnDates = (tx: Tx, dates: readonly SellDate[], keys: readonly string[], ownOrderId?: string) =>
  tx
    .select({
      performanceId: performanceSeat.performanceId,
      seatId: performanceSeat.seatId,
      key: seat.seatKey,
      zoneKey: seat.zoneKey,
      status: performanceSeat.status,
      orderId: performanceSeat.orderId,
      holdExpiresAt: performanceSeat.holdExpiresAt,
      blockReason: performanceSeat.blockReason,
    })
    .from(performanceSeat)
    .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
    .where(
      or(
        and(
          inArray(
            performanceSeat.performanceId,
            dates.map((d) => d.performanceId),
          ),
          inArray(seat.seatingPlanVersionId, [...new Set(dates.map((d) => d.versionId))]),
          inArray(seat.seatKey, [...keys]),
        ),
        ownOrderId ? eq(performanceSeat.orderId, ownOrderId) : undefined,
      ),
    )
    .orderBy(asc(performanceSeat.seatId), asc(performanceSeat.performanceId))
    .for("update", { of: [performanceSeat] });

/** Per key its seat on every date, in their order; refused when one is missing or not `mayTake`. */
function onEveryDate(
  seats: readonly LockedSeat[],
  dates: readonly SellDate[],
  keys: readonly string[],
  mayTake: (s: LockedSeat) => boolean,
) {
  const chosen = keys.map((key) => dates.map((d) => seats.find((s) => s.key === key && s.performanceId === d.performanceId)));
  const missing = keys.filter((_, i) => chosen[i]!.some((s) => !s));
  if (missing.length)
    throw new DomainError(
      "seat_not_found",
      missing.map((key) => ({ path: key, message: "not_found" })),
    );
  const taken = keys.filter((_, i) => chosen[i]!.some((s) => !mayTake(s!)));
  if (taken.length)
    throw new DomainError(
      "seat_taken",
      taken.map((key) => ({ path: key, message: "taken" })),
    );
  return chosen as LockedSeat[][];
}

/** Puts the seats in the basket or order `orderId`; whoever's time was over loses its lines for them. */
async function takeSeats(tx: Tx, seats: readonly LockedSeat[], orderId: string, holdExpiresAt: Date, keepReason: boolean) {
  for (const [performanceId, own] of Map.groupBy(seats, (s) => s.performanceId)) {
    await dropHeldLines(
      tx,
      performanceId,
      own.filter((s) => s.orderId !== orderId),
    );
    await tx
      .update(performanceSeat)
      .set({ status: "held" satisfies SeatStatus, orderId, holdExpiresAt, ...(keepReason ? {} : { blockReason: null }) })
      .where(
        and(
          eq(performanceSeat.performanceId, performanceId),
          inArray(
            performanceSeat.seatId,
            own.map((s) => s.seatId),
          ),
        ),
      );
  }
}

/** What a seat costs at this rate on all dates together. */
function priceOf(rate: TicketType | undefined, seats: readonly { zoneKey: string | null }[], key: string): number {
  const price = rate ? priceInZone(rate, seats[0]!.zoneKey) : "unavailable";
  if (price === "unavailable") throw new DomainError("ticket_type_not_available", [{ path: key, message: "not_for_sale" }]);
  return price ?? 0;
}

export type SubscriptionHold = {
  token: string | null;
  slug: string;
  /** All the seats the basket should hold; none = empty it. */
  seatKeys: readonly string[];
  /** The personal link of who may keep these seats. */
  renewalToken?: string | null;
};

/** Sets which seats of a subscription the buyer's basket holds, on all its dates. All or nothing, like `holdSeats`. */
export async function holdSubscription(input: SubscriptionHold, now = new Date()): Promise<Cart> {
  const keys = [...new Set(input.seatKeys)];
  return db().transaction(async (tx) => {
    const [known] = await tx.select({ id: subscription.id }).from(subscription).where(eq(subscription.slug, input.slug));
    if (!known) throw new DomainError("subscription_not_found");
    // The basket before the seats, as everywhere.
    let cart = await openCart(tx, input.token, now);
    if (!cart && keys.length === 0) throw new DomainError("cart_not_found");
    const lines = cart
      ? await tx
          .select({ typeId: orderLine.ticketTypeId, key: seat.seatKey })
          .from(orderLine)
          .leftJoin(seat, eq(seat.id, orderLine.seatId))
          .where(eq(orderLine.orderId, cart.id))
      : [];
    const { row, dates, rates } = await forSale(tx, known.id);
    if (lines.some((l) => !rates.some((r) => r.id === l.typeId))) throw new DomainError("cart_other_event");

    let renewal: typeof subscriptionRenewal.$inferSelect | undefined;
    if (input.renewalToken && keys.length > 0) {
      // Two browsers with one link: the second waits here, and then sees the basket of the first.
      const byToken = eq(subscriptionRenewal.tokenHash, hashToken(input.renewalToken));
      [renewal] = await tx.select().from(subscriptionRenewal).where(byToken).for("update");
      const found = renewal && (await findRenewal(input.slug, input.renewalToken, now, tx));
      if (!renewal || !found) throw new DomainError("renewal_not_found");
      if (found.status !== "open") throw new DomainError("renewal_closed");
      const [elsewhere] = await tx
        .select({ id: order.id })
        .from(order)
        .where(and(eq(order.id, renewal.orderId ?? cart?.id ?? renewal.id), eq(order.status, "cart"), gt(order.expiresAt, now)));
      if (elsewhere && elsewhere.id !== cart?.id)
        throw new DomainError(
          "seat_taken",
          keys.map((key) => ({ path: key, message: "taken" })),
        );
      const other = keys.filter((k) => !renewal!.seatKeys.includes(k));
      if (other.length)
        throw new DomainError(
          "seat_not_found",
          other.map((key) => ({ path: key, message: "not_yours" })),
        );
    } else if (cart && keys.every((k) => lines.some((l) => l.key === k))) {
      // Only giving seats back: always possible, and what stays is still renewed with the link it came from.
      [renewal] = await tx.select().from(subscriptionRenewal).where(eq(subscriptionRenewal.orderId, cart.id));
      if (keys.length === 0) renewal = undefined;
    } else {
      if (subscriptionSale(row, dates, now) !== "open") throw new DomainError("subscription_not_on_sale");
      if (keys.length > ticketLimit(null)) throw new DomainError("cart_full");
    }

    const locked = await lockOnDates(tx, dates, keys, cart?.id);
    const own = (s: LockedSeat) => cart !== null && s.status === "held" && s.orderId === cart.id;
    const keptForMe = (s: LockedSeat) =>
      renewal !== undefined &&
      s.blockReason === renewalBlock(renewal.id) &&
      (s.status === "blocked" || (s.status === "held" && holdExpired(s.holdExpiresAt, now)));
    const chosen = onEveryDate(locked, dates, keys, (s) => own(s) || keptForMe(s) || seatFree(s, now));
    const values = chosen.flatMap((seats) => {
      const key = seats[0]!.key;
      // To start from: the first rate for buyers that sells in this zone. They choose another at checkout.
      const rate = rates.find((r) => r.visibility === "public" && priceInZone(r, seats[0]!.zoneKey) !== "unavailable");
      if (!rate) throw new DomainError("seat_not_for_sale", [{ path: key, message: "not_for_sale" }]);
      const shares = splitCents(priceOf(rate, seats, key), seats.length);
      return seats.map((s, i) => ({
        performanceId: s.performanceId,
        ticketTypeId: rate.id,
        seatId: s.seatId,
        unitPriceCents: shares[i]!,
        totalCents: shares[i]!,
      }));
    });

    let token: string | undefined;
    if (!cart) ({ cart, token } = await startCart(tx, now));
    else cart = await restartIfEmpty(tx, cart, now);
    const cartId = cart.id;

    await tx.delete(orderLine).where(eq(orderLine.orderId, cartId));
    const taken = chosen.flat();
    const isTaken = new Set(taken.map((s) => `${s.performanceId}/${s.seatId}`));
    // First everything the basket had goes back, then it takes what is chosen: a seat in both only changes in between.
    const freed = await freeSeats(tx, and(eq(performanceSeat.orderId, cartId), eq(performanceSeat.status, "held")));
    await takeSeats(tx, taken, cartId, cart.expiresAt!, true);
    if (values.length > 0) await tx.insert(orderLine).values(values.map((v) => ({ ...v, orderId: cartId })));
    await recalculate(tx, cartId);
    // A basket belongs to one link at most, and only while it holds that link's seats.
    await tx
      .update(subscriptionRenewal)
      .set({ orderId: null })
      .where(and(eq(subscriptionRenewal.orderId, cartId), renewal ? ne(subscriptionRenewal.id, renewal.id) : undefined));
    if (renewal) await tx.update(subscriptionRenewal).set({ orderId: cartId }).where(eq(subscriptionRenewal.id, renewal.id));
    await announceSeats(
      tx,
      [
        ...freed.filter((s) => !isTaken.has(`${s.performanceId}/${s.seatId}`)),
        ...taken.map((s) => ({ performanceId: s.performanceId, key: s.key, status: "held" as const })),
      ],
      now,
    );
    const [fresh] = await tx.select().from(order).where(eq(order.id, cartId));
    return toCart(tx, fresh!, token, now);
  });
}

export type SubscriptionChoice = { seatKey: string; ticketTypeId?: string; attendeeName?: string | null };

type CartLine = { line: typeof orderLine.$inferSelect; seatKey: string | null; zoneKey: string | null; startsAt: Date };

/** The lines of a basket with a subscription at checkout: the rate and name per seat, today's prices over its dates. */
export async function priceSubscription(
  tx: Tx,
  cartId: string,
  subscriptionId: string,
  lines: readonly CartLine[],
  choices: readonly SubscriptionChoice[],
  now: Date,
): Promise<{
  title: LocalizedText;
  eventId: null;
  priced: { line: CartLine["line"]; seatKey: string; type: TicketType; names: string[]; family: null; unit: number; quantity: number }[];
}> {
  const { row, dates, rates } = await forSale(tx, subscriptionId);
  const [renewal] = await tx
    .select({ id: subscriptionRenewal.id })
    .from(subscriptionRenewal)
    .where(eq(subscriptionRenewal.orderId, cartId));
  // Who came with their own link may finish after its last day: the seats are in their basket.
  const open = renewal ? row.status === "published" && !subscriptionStarted(dates, now) : subscriptionSale(row, dates, now) === "open";
  if (!open) throw new DomainError("subscription_not_on_sale");

  const bySeat = Map.groupBy(lines, (l) => l.seatKey!);
  for (const c of choices)
    if (!bySeat.has(c.seatKey)) throw new DomainError("seat_not_found", [{ path: c.seatKey, message: "not_in_basket" }]);
  const priced = [...bySeat].flatMap(([key, unsorted]) => {
    const own = unsorted.toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || (a.line.id < b.line.id ? -1 : 1));
    // A date was cancelled since the seats were chosen: the buyer chooses again, for what goes on.
    if (own.length !== dates.length || !dates.every((d) => own.some((l) => l.line.performanceId === d.performanceId)))
      throw new DomainError("subscription_not_on_sale");
    const choice = choices.find((c) => c.seatKey === key);
    const type = rates.find((r) => r.id === (choice?.ticketTypeId ?? own[0]!.line.ticketTypeId) && r.visibility === "public");
    const shares = splitCents(priceOf(type, own, key), own.length);
    const name = choice?.attendeeName?.trim() ?? "";
    if (type!.requiresAttendeeName && !name) throw new DomainError("attendee_names_required", [{ path: key, message: "name_required" }]);
    return own.map((l, i) => ({
      line: l.line,
      seatKey: key,
      type: type!,
      names: type!.requiresAttendeeName ? [name] : [],
      family: null,
      unit: shares[i]!,
      quantity: 1,
    }));
  });
  return { title: row.name, eventId: null, priced };
}

/**
 * The lines of a subscription sold at the box office, with its seats locked: staff may also take blocked ones, sell their
 * own rates and sell outside the sales period, but not once it has started.
 */
export async function subscriptionForBoxOffice(
  tx: Tx,
  subscriptionId: string,
  choices: readonly (SubscriptionChoice & { ticketTypeId: string })[],
  now: Date,
) {
  const { row, dates, rates } = await forSale(tx, subscriptionId);
  if (subscriptionStarted(dates, now)) throw new DomainError("subscription_not_on_sale");
  const keys = choices.map((c) => c.seatKey);
  const chosen = onEveryDate(await lockOnDates(tx, dates, keys), dates, keys, (s) => s.status === "blocked" || seatFree(s, now));
  const lines = choices.flatMap((c, i) => {
    const type = rates.find((r) => r.id === c.ticketTypeId);
    const shares = splitCents(priceOf(type, chosen[i]!, c.seatKey), dates.length);
    return chosen[i]!.map((s, d) => ({
      performanceId: s.performanceId,
      seatId: s.seatId,
      seatKey: c.seatKey,
      type: type!,
      family: null,
      unit: shares[d]!,
      quantity: 1,
      names: [c.attendeeName ?? ""],
    }));
  });
  const taken = chosen.flat();
  const holdFor = async (orderId: string, until: Date) => {
    await takeSeats(tx, taken, orderId, until, false);
    await announceSeats(
      tx,
      taken.map((s) => ({ performanceId: s.performanceId, key: s.key, status: "held" as const })),
      now,
    );
  };
  return { title: row.name, lines, holdFor };
}
