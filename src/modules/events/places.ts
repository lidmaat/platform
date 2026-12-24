import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { type Availability, availabilityOf } from "@/core/availability";
import { type SeatStatus } from "@/core/events";
import { type Reader } from "@/db";
import { order, orderLine, performance, performanceSeat } from "@/db/schema";

// How many places a performance has left: seats by status and free places (no seat) by order line.
// Used by the public pages, the live updates after a change, and by orders when they take places.
// Reads only the tables, so the rest of the events module and orders can both depend on it.

type Place = { total: number; free: number; held: number };

/**
 * What a buyer should think a seat's status is at `now`: a seat of a basket whose time is over
 * is free (the job that gives it back may not have run yet; `holdSeats` can take it anyway).
 */
export const liveStatus = (now: Date): SQL<SeatStatus> =>
  sql<SeatStatus>`case when ${performanceSeat.status} = 'held' and ${performanceSeat.holdExpiresAt} <= ${now} then 'available' else ${performanceSeat.status} end`;

/** How many places an order line takes: its quantity, less its tickets that were cancelled (they give their place back). */
export const placesOfLine = sql<number>`(${orderLine.quantity} - (select count(*)::int from ticket t where t.order_line_id = ${orderLine.id} and t.status = 'cancelled'))`;

/**
 * Free places (no seat) taken per performance: `sold` in orders that are being paid or done, `held` in
 * baskets whose time is not over. `except` leaves out one basket (the buyer's own).
 */
export async function placesTaken(
  q: Reader,
  performanceIds: readonly string[],
  now: Date,
  except?: string,
): Promise<Map<string, { held: number; sold: number }>> {
  const result = new Map<string, { held: number; sold: number }>();
  if (performanceIds.length === 0) return result;
  const rows = await q
    .select({
      id: orderLine.performanceId,
      status: order.status,
      n: sql<number>`coalesce(sum(${placesOfLine}), 0)::int`,
    })
    .from(orderLine)
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(
      and(
        inArray(orderLine.performanceId, [...performanceIds]),
        sql`${orderLine.seatId} is null`,
        eq(orderLine.kind, "ticket"),
        sql`(${order.status} in ('pending_payment', 'confirmed') or (${order.status} = 'cart' and ${order.expiresAt} > ${now}))`,
        except ? sql`${order.id} <> ${except}` : undefined,
      ),
    )
    .groupBy(orderLine.performanceId, order.status);
  for (const { id, status, n } of rows) {
    const taken = result.get(id!) ?? { held: 0, sold: 0 };
    if (status === "cart") taken.held += n;
    else taken.sold += n;
    result.set(id!, taken);
  }
  return result;
}

/**
 * Places per performance: seats by status (blocked ones are not for sale), or free places without seats. A capacity
 * next to seats is not counted: free places are not sold there (online nor at the box office), so they would keep a
 * sold-out date "available".
 */
export async function placesOf(q: Reader, performances: { id: string; capacity: number | null }[], now: Date): Promise<Map<string, Place>> {
  const result = new Map<string, Place>(performances.map((p) => [p.id, { total: 0, free: 0, held: 0 }]));
  if (performances.length === 0) return result;
  const rows = await q
    .select({ id: performanceSeat.performanceId, status: liveStatus(now), n: sql<number>`count(*)::int` })
    .from(performanceSeat)
    .where(
      inArray(
        performanceSeat.performanceId,
        performances.map((p) => p.id),
      ),
    )
    // By position: the status is an expression with a parameter, which Postgres would not see as the same twice.
    .groupBy(sql`1`, sql`2`);
  const seated = new Set<string>();
  for (const { id, status, n } of rows) {
    seated.add(id);
    const place = result.get(id)!;
    if (status === "blocked") continue;
    place.total += n;
    if (status === "available") place.free += n;
    if (status === "held") place.held += n;
  }
  // Free places exist only where a capacity is set and there are no seats: a date with a seating plan skips this
  // query, which runs in every seat hold of a big sale (it would read every order line of the date to find none).
  const withPlaces = performances.filter((p) => (p.capacity ?? 0) > 0 && !seated.has(p.id));
  for (const p of withPlaces) Object.assign(result.get(p.id)!, { total: p.capacity!, free: p.capacity! });
  for (const [id, taken] of await placesTaken(
    q,
    withPlaces.map((p) => p.id),
    now,
  )) {
    const place = result.get(id)!;
    place.free -= taken.held + taken.sold;
    place.held += taken.held;
  }
  return result;
}

/**
 * How a performance stands for buyers, and how many free places (no seat) are left: after a change,
 * read it in the transaction that made it. `freePlaces` is null at a performance with a seating plan.
 */
export async function standingOfPerformance(
  q: Reader,
  performanceId: string,
  now = new Date(),
): Promise<{ availability: Availability; freePlaces: number | null }> {
  const [row] = await q
    .select({ id: performance.id, capacity: performance.capacity, plan: performance.seatingPlanVersionId })
    .from(performance)
    .where(eq(performance.id, performanceId));
  if (!row) return { availability: "sold_out", freePlaces: null };
  const place = (await placesOf(q, [row], now)).get(row.id)!;
  return { availability: availabilityOf(place), freePlaces: row.plan === null && row.capacity !== null ? Math.max(0, place.free) : null };
}

// Whether anything was ordered of an event, a date or a ticket type: what staff may still change depends
// on it. Reads only the tables, so the events module does not depend on orders.

/**
 * Whether any order line matches: of an order (also a cancelled one, which is kept) or of a basket. Orders
 * and baskets that ran out lose their lines. The caller holds the event's lock.
 */
export async function hasOrderLines(q: Reader, where: SQL): Promise<boolean> {
  const rows = await q.select({ id: orderLine.id }).from(orderLine).where(where).limit(1);
  return rows.length > 0;
}

/** The same, for the lines of these performances. */
export const performancesHaveOrders = async (q: Reader, performanceIds: readonly string[]): Promise<boolean> =>
  performanceIds.length > 0 && hasOrderLines(q, inArray(orderLine.performanceId, [...performanceIds]));
