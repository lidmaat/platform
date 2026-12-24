import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { DEFAULT_SEAT_HOLD_MINUTES, holdDeadline, holdExpired, MAX_SEAT_HOLD_MINUTES, MIN_SEAT_HOLD_MINUTES } from "@/core/orders";
import { db, one, type Reader, type Tx } from "@/db";
import { event, order, orderLine, organization, performance, seat, ticketType } from "@/db/schema";
import { type LocalizedText } from "@/core/text";
import { hashToken, newToken } from "@/server/seal";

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
