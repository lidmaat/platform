import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { order, orderLine, payment, performance, performanceSeat, refund, ticket } from "@/db/schema";
import { placesTaken } from "@/modules/events/places";

// The numbers of an event for staff (design doc 05 §7): per performance what is sold, in and free, and for the event its
// revenue, tickets and orders. Money is what came in less what went back.

export type PerformanceSales = { tickets: number; checkedIn: number; free: number };

export type EventSales = {
  revenueCents: number;
  tickets: number;
  orders: number;
  performances: Map<string, PerformanceSales>;
};

export async function eventSales(eventId: string, now = new Date()): Promise<EventSales> {
  const performances = await db()
    .select({ id: performance.id, capacity: performance.capacity, planned: isNotNull(performance.seatingPlanVersionId) })
    .from(performance)
    .where(eq(performance.eventId, eventId));
  const ids = performances.map((p) => p.id);
  if (ids.length === 0) return { revenueCents: 0, tickets: 0, orders: 0, performances: new Map() };

  // The orders of this event: an order holds one event (design doc 05 §3).
  const ordersOfEvent = db().selectDistinct({ id: orderLine.orderId }).from(orderLine).where(inArray(orderLine.performanceId, ids));

  const [tickets, freeSeats, taken, [orders], [paid], [back]] = await Promise.all([
    db()
      .select({
        performanceId: ticket.performanceId,
        tickets: sql<number>`count(*)::int`,
        checkedIn: sql<number>`count(${ticket.firstCheckedInAt})::int`,
      })
      .from(ticket)
      .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
      .innerJoin(order, eq(order.id, orderLine.orderId))
      .where(and(inArray(ticket.performanceId, ids), eq(ticket.status, "valid"), eq(order.status, "confirmed")))
      .groupBy(ticket.performanceId),
    db()
      .select({ performanceId: performanceSeat.performanceId, n: sql<number>`count(*)::int` })
      .from(performanceSeat)
      .where(
        and(
          inArray(performanceSeat.performanceId, ids),
          sql`(${performanceSeat.status} = 'available' or (${performanceSeat.status} = 'held' and ${performanceSeat.holdExpiresAt} <= ${now}))`,
        ),
      )
      .groupBy(performanceSeat.performanceId),
    placesTaken(
      db(),
      performances.filter((p) => !p.planned && p.capacity !== null).map((p) => p.id),
      now,
    ),
    db()
      .select({ n: sql<number>`count(*)::int` })
      .from(order)
      .where(and(inArray(order.id, ordersOfEvent), eq(order.status, "confirmed"))),
    db()
      .select({ cents: sql<number>`coalesce(sum(${payment.amountCents}), 0)::int` })
      .from(payment)
      .where(and(inArray(payment.orderId, ordersOfEvent), eq(payment.status, "paid"))),
    db()
      .select({ cents: sql<number>`coalesce(sum(${refund.amountCents}), 0)::int` })
      .from(refund)
      .innerJoin(payment, eq(payment.id, refund.paymentId))
      .where(and(inArray(payment.orderId, ordersOfEvent), ne(refund.status, "failed"))),
  ]);

  const ticketsOf = new Map(tickets.map((r) => [r.performanceId, r]));
  const freeOf = new Map(freeSeats.map((r) => [r.performanceId, r.n]));
  const result = new Map<string, PerformanceSales>();
  for (const p of performances) {
    const t = ticketsOf.get(p.id);
    const places = taken.get(p.id) ?? { held: 0, sold: 0 };
    const free = p.planned ? (freeOf.get(p.id) ?? 0) : Math.max(0, (p.capacity ?? 0) - places.held - places.sold);
    result.set(p.id, { tickets: t?.tickets ?? 0, checkedIn: t?.checkedIn ?? 0, free });
  }
  return {
    revenueCents: (paid?.cents ?? 0) - (back?.cents ?? 0),
    tickets: tickets.reduce((sum, r) => sum + r.tickets, 0),
    orders: orders?.n ?? 0,
    performances: result,
  };
}
