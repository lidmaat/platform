import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { DEFAULT_SEAT_HOLD_MINUTES, holdDeadline, holdExpired, MAX_SEAT_HOLD_MINUTES, MIN_SEAT_HOLD_MINUTES } from "@/core/orders";
import { db, one, type Reader, type Tx } from "@/db";
import { event, order, orderLine, organization, performance, performanceSeat, seat, subscription, ticketType } from "@/db/schema";
import { type PassDate } from "@/core/events";
import { type LocalizedText } from "@/core/text";
import { passDatesOfTypes, shownPassDates } from "@/modules/events/places";
import { hashToken, newToken } from "@/server/seal";
import { type AppliedDiscount, priceOrder } from "./discounts";

// The basket itself: opening it, reading it, its total. Holding places in it is in holds.ts and places.ts.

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
  /** In a subscription: for all its dates together. */
  unitPriceCents: number;
};

/** Seats on all dates of a subscription: one entry per seat, with the address of its first date. */
type CartSubscription = {
  slug: string;
  name: LocalizedText;
  dates: { eventTitle: LocalizedText; startsAt: Date }[];
  seats: CartSeat[];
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
  /** A pass: all the dates it is for (the performance is only where it was chosen). */
  passDates: PassDate[] | null;
  /** How many tickets; a family ticket is one, for `persons` people. */
  quantity: number;
  persons: number;
  unitPriceCents: number;
};

/** A flex pass: a line per chosen date, bought and given back together. */
type CartFlexPass = {
  id: string;
  eventSlug: string;
  ticketTypeId: string;
  ticketTypeName: LocalizedText;
  dates: { performanceId: string; startsAt: Date }[];
  unitPriceCents: number;
};

export type Cart = {
  /** Only in the answer that creates the basket: the caller keeps it, we keep a hash. */
  token?: string;
  status: "cart";
  expiresAt: Date;
  seats: CartSeat[];
  places: CartPlace[];
  flexPasses: CartFlexPass[];
  /** Set: the basket holds a subscription, and nothing else. */
  subscription: CartSubscription | null;
  /** The discounts that count by themselves; a code is typed at checkout. */
  discounts: AppliedDiscount[];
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

/** The subscription the basket holds seats of, or null. */
export async function cartSubscriptionId(q: Reader, cartId: string): Promise<string | null> {
  const [line] = await q
    .select({ id: ticketType.subscriptionId })
    .from(orderLine)
    .innerJoin(ticketType, eq(ticketType.id, orderLine.ticketTypeId))
    .where(eq(orderLine.orderId, cartId))
    .limit(1);
  return line?.id ?? null;
}

/** One basket per event (design doc 05 §3), and none next to a subscription. */
export async function refuseOtherEvent(tx: Tx, cartId: string, eventId: string): Promise<void> {
  const [other] = await tx
    .select({ eventId: performance.eventId, subscriptionId: ticketType.subscriptionId })
    .from(orderLine)
    .innerJoin(performance, eq(performance.id, orderLine.performanceId))
    .leftJoin(ticketType, eq(ticketType.id, orderLine.ticketTypeId))
    .where(eq(orderLine.orderId, cartId))
    .limit(1);
  if (other && (other.eventId !== eventId || other.subscriptionId)) throw new DomainError("cart_other_event");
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

/** Whether the basket is an offer of the waiting list, with more than the normal time. */
export const hasOfferTime = async (tx: Tx, cart: typeof order.$inferSelect, now: Date) =>
  cart.expiresAt !== null && cart.expiresAt > holdDeadline(now, await seatHoldMinutes(tx));

/**
 * An offer of the waiting list holds its places for hours. Once the buyer adds something, the basket gets the normal time, or
 * everything they add would be held that long too.
 */
export async function endOfferTime(tx: Tx, cart: typeof order.$inferSelect, now: Date): Promise<typeof order.$inferSelect> {
  if (!(await hasOfferTime(tx, cart, now))) return cart;
  const expiresAt = holdDeadline(now, await seatHoldMinutes(tx));
  await tx
    .update(performanceSeat)
    .set({ holdExpiresAt: expiresAt })
    .where(and(eq(performanceSeat.orderId, cart.id), eq(performanceSeat.status, "held")));
  return one(await tx.update(order).set({ expiresAt }).where(eq(order.id, cart.id)).returning());
}

/** What the basket holds, in a stable order. */
async function cartSeats(q: Reader, orderId: string): Promise<(CartSeat & { subscriptionId: string | null })[]> {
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
      subscriptionId: ticketType.subscriptionId,
    })
    .from(orderLine)
    .leftJoin(ticketType, eq(ticketType.id, orderLine.ticketTypeId))
    .innerJoin(seat, eq(seat.id, orderLine.seatId))
    .innerJoin(performance, eq(performance.id, orderLine.performanceId))
    .innerJoin(event, eq(event.id, performance.eventId))
    .where(eq(orderLine.orderId, orderId))
    .orderBy(asc(orderLine.createdAt), asc(orderLine.id));
  return rows.map((r) => ({ ...r, performanceId: r.performanceId! }));
}

/** The places without a seat the basket holds, in a stable order; those of flex passes with their pass (`familyId`). */
async function cartPlaces(q: Reader, orderId: string): Promise<(CartPlace & { flexId: string | null })[]> {
  const rows = await q
    .select({
      lineId: orderLine.id,
      performanceId: orderLine.performanceId,
      ticketTypeId: orderLine.ticketTypeId,
      ticketTypeName: ticketType.name,
      quantity: sql<number>`${orderLine.quantity} / ${ticketType.persons}`,
      persons: ticketType.persons,
      flexId: orderLine.familyId,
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
  const passes = await passDatesOfTypes(
    q,
    rows.map((r) => r.ticketTypeId),
  );
  return rows.map((r) => ({
    ...r,
    performanceId: r.performanceId!,
    ticketTypeId: r.ticketTypeId!,
    passDates: shownPassDates(passes.get(r.ticketTypeId!)),
  }));
}

/** For how many people the basket holds tickets (seats and places); a flex pass is one. */
export async function ticketsInCart(q: Reader, orderId: string, exceptLine?: string): Promise<number> {
  const [row] = await q
    .select({ n: sql<number>`round(coalesce(sum(${orderLine.quantity}::numeric / coalesce(${ticketType.flexDates}, 1)), 0))::int` })
    .from(orderLine)
    .innerJoin(ticketType, eq(ticketType.id, orderLine.ticketTypeId))
    .where(and(eq(orderLine.orderId, orderId), eq(orderLine.kind, "ticket"), exceptLine ? ne(orderLine.id, exceptLine) : undefined));
  return row!.n;
}

async function cartSubscription(q: Reader, orderId: string, id: string, lines: CartSeat[]): Promise<CartSubscription> {
  const [found] = await q.select({ slug: subscription.slug, name: subscription.name }).from(subscription).where(eq(subscription.id, id));
  const dates = await q
    .selectDistinct({ id: performance.id, eventTitle: event.title, startsAt: performance.startsAt })
    .from(orderLine)
    .innerJoin(performance, eq(performance.id, orderLine.performanceId))
    .innerJoin(event, eq(event.id, performance.eventId))
    .where(eq(orderLine.orderId, orderId))
    .orderBy(asc(performance.startsAt), asc(performance.id));
  return {
    ...found!,
    dates: dates.map(({ eventTitle, startsAt }) => ({ eventTitle, startsAt })),
    seats: [...Map.groupBy(lines, (l) => l.seatKey).values()].map((seats) => ({
      ...seats[0]!,
      unitPriceCents: seats.reduce((sum, s) => sum + s.unitPriceCents, 0),
    })),
  };
}

export async function toCart(q: Reader, row: typeof order.$inferSelect, token: string | undefined, now: Date): Promise<Cart> {
  const seats = await cartSeats(q, row.id);
  const subscription = seats[0]?.subscriptionId ? await cartSubscription(q, row.id, seats[0].subscriptionId, seats) : null;
  const all = await cartPlaces(q, row.id);
  const places = all.filter((p) => p.flexId === null);
  const flexPasses = [...Map.groupBy(all, (p) => p.flexId)].flatMap(([id, dates]) => (id === null ? [] : [{ id, dates }]));
  // Worked out when it is read, not kept: a discount may start or end while the basket waits.
  const price = await priceOrder(
    q,
    [
      ...seats.map((s) => ({ ...s, quantity: 1, family: null })),
      ...places.map((p) => ({ ...p, seatKey: null, family: null })),
      ...flexPasses.flatMap((f, family) => f.dates.map((p) => ({ ...p, seatKey: null, family }))),
    ].flatMap(({ performanceId, ticketTypeId, seatKey, unitPriceCents: unit, quantity, family }) =>
      ticketTypeId ? [{ performanceId, ticketTypeId, seatKey, unit, quantity, family }] : [],
    ),
    null,
    now,
  );
  return {
    ...(token ? { token } : {}),
    status: "cart",
    expiresAt: row.expiresAt!,
    seats: subscription ? [] : seats,
    subscription,
    places,
    flexPasses: flexPasses.map(({ id, dates }) => ({
      id,
      eventSlug: dates[0]!.eventSlug,
      ticketTypeId: dates[0]!.ticketTypeId,
      ticketTypeName: dates[0]!.ticketTypeName,
      dates: dates
        .map(({ performanceId, startsAt }) => ({ performanceId, startsAt }))
        .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()),
      unitPriceCents: dates.reduce((sum, d) => sum + d.unitPriceCents, 0),
    })),
    discounts: price.discounts,
    totalCents: row.totalCents - (price.subtotalCents - price.totalCents),
  };
}

/** Totals follow the lines; what discounts take off them is worked out by `toCart`, and kept at checkout. */
export async function recalculate(tx: Tx, orderId: string) {
  await tx
    .update(order)
    .set({
      subtotalCents: sql`(select coalesce(sum(${orderLine.totalCents}), 0) from ${orderLine} where ${orderLine.orderId} = ${orderId})`,
      totalCents: sql`(select coalesce(sum(${orderLine.totalCents}), 0) from ${orderLine} where ${orderLine.orderId} = ${orderId})`,
    })
    .where(eq(order.id, orderId));
}

/** The basket with this token, or null when it is unknown or over. */
export async function getCart(token: string, now = new Date()): Promise<Cart | null> {
  const [row] = await db()
    .select()
    .from(order)
    .where(and(eq(order.accessTokenHash, hashToken(token)), eq(order.status, "cart")));
  return row && !holdExpired(row.expiresAt, now) ? toCart(db(), row, undefined, now) : null;
}

/** Whether this token opens a basket that is not over: without reading what it holds. */
export async function hasOpenCart(token: string, now = new Date()): Promise<boolean> {
  const [row] = await db()
    .select({ expiresAt: order.expiresAt })
    .from(order)
    .where(and(eq(order.accessTokenHash, hashToken(token)), eq(order.status, "cart")));
  return row !== undefined && !holdExpired(row.expiresAt, now);
}
