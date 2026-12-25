import { and, eq, inArray, isNotNull, ne, notInArray, sql, asc } from "drizzle-orm";
import { db } from "@/db";
import { order, orderLine, payment, performance, performanceSeat, refund, ticket, ticketType, event } from "@/db/schema";
import { listExtras } from "@/modules/events/extras";
import { placesTaken } from "@/modules/events/places";
import { type LocalizedText } from "@/core/text";
import { countNeedingAttention } from "./admin";
import { liveAround, ticketCounts } from "./shared";

// The numbers of an event for staff (design doc 05 §7): per performance what is sold, in and free, and for the event its
// revenue, tickets and orders. Money is what came in less what went back.

/** `free` is null when the places are unlimited. */
type PerformanceSales = { tickets: number; checkedIn: number; free: number | null };

export type EventSales = {
  revenueCents: number;
  /** The part of it that is for extras. */
  extrasCents: number;
  tickets: number;
  orders: number;
  performances: Map<string, PerformanceSales>;
};

export async function eventSales(eventId: string, now = new Date()): Promise<EventSales> {
  const performances = await db()
    .select({ id: performance.id, capacity: performance.capacity, planned: isNotNull(performance.seatingPlanId) })
    .from(performance)
    .where(eq(performance.eventId, eventId));
  const ids = performances.map((p) => p.id);
  if (ids.length === 0) return { revenueCents: 0, extrasCents: 0, tickets: 0, orders: 0, performances: new Map() };

  // The orders of this event: an order holds one event (design doc 05 §3), but one for a subscription may hold several.
  const ordersOfEvent = db().selectDistinct({ id: orderLine.orderId }).from(orderLine).where(inArray(orderLine.performanceId, ids));

  const subscriptionRates = db().select({ id: ticketType.id }).from(ticketType).where(isNotNull(ticketType.subscriptionId));
  const singleOrders = and(
    inArray(payment.orderId, ordersOfEvent),
    notInArray(
      payment.orderId,
      db()
        .select({ id: orderLine.orderId })
        .from(orderLine)
        .where(and(inArray(orderLine.performanceId, ids), inArray(orderLine.ticketTypeId, subscriptionRates))),
    ),
  );

  const [extras, ticketsOf, [tickets], freeSeats, taken, [orders], [paid], [back], [ofSubscriptions]] = await Promise.all([
    listExtras(eventId),
    ticketCounts(db(), ids),
    // Not the sum of the dates: a pass is one ticket for several.
    db()
      .select({ n: sql<number>`count(*)::int` })
      .from(ticket)
      .where(and(inArray(ticket.performanceId, ids), eq(ticket.status, "valid"))),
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
      .where(and(singleOrders, eq(payment.status, "paid"))),
    db()
      .select({ cents: sql<number>`coalesce(sum(${refund.amountCents}), 0)::int` })
      .from(refund)
      .innerJoin(payment, eq(payment.id, refund.paymentId))
      .where(and(singleOrders, ne(refund.status, "failed"))),
    // Of a subscription only the share of these dates, as long as the ticket is valid (a cancelled one is paid back).
    db()
      .select({ cents: sql<number>`coalesce(sum(${orderLine.totalCents}), 0)::int` })
      .from(ticket)
      .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
      .where(and(inArray(ticket.performanceId, ids), eq(ticket.status, "valid"), inArray(ticket.ticketTypeId, subscriptionRates))),
  ]);

  const freeOf = new Map(freeSeats.map((r) => [r.performanceId, r.n]));
  const result = new Map<string, PerformanceSales>();
  for (const p of performances) {
    const t = ticketsOf.get(p.id);
    const places = taken.get(p.id) ?? { held: 0, sold: 0 };
    const free = p.planned ? (freeOf.get(p.id) ?? 0) : p.capacity === null ? null : Math.max(0, p.capacity - places.held - places.sold);
    result.set(p.id, { tickets: t?.valid ?? 0, checkedIn: t?.checkedIn ?? 0, free });
  }
  return {
    revenueCents: (paid?.cents ?? 0) - (back?.cents ?? 0) + (ofSubscriptions?.cents ?? 0),
    extrasCents: extras.reduce((sum, e) => sum + e.revenueCents, 0),
    tickets: tickets?.n ?? 0,
    orders: orders?.n ?? 0,
    performances: result,
  };
}

// The Tickets part of the admin overview (/dashboard): the totals, what needs a person, and the next dates.

type UpcomingDate = {
  eventTitle: LocalizedText;
  eventSlug: string;
  date: string;
  startsAt: Date;
  tickets: number;
  /** Null when the places are unlimited. */
  free: number | null;
};

export type TicketsDashboard = {
  revenueCents: number;
  tickets: number;
  orders: number;
  /** Orders paid after they ran out: a person has to settle them. */
  attention: number;
  upcoming: UpcomingDate[];
};

/** How many coming dates the overview shows. */
const UPCOMING = 5;

export async function ticketsDashboard(now = new Date()): Promise<TicketsDashboard> {
  const [[paid], [back], [tickets], [orders], attention, next] = await Promise.all([
    db()
      .select({ cents: sql<number>`coalesce(sum(${payment.amountCents}), 0)::int` })
      .from(payment)
      .where(eq(payment.status, "paid")),
    db()
      .select({ cents: sql<number>`coalesce(sum(${refund.amountCents}), 0)::int` })
      .from(refund)
      .where(ne(refund.status, "failed")),
    db()
      .select({ n: sql<number>`count(*)::int` })
      .from(ticket)
      .where(eq(ticket.status, "valid")),
    db()
      .select({ n: sql<number>`count(*)::int` })
      .from(order)
      .where(eq(order.status, "confirmed")),
    countNeedingAttention(),
    db()
      .select({
        id: performance.id,
        slug: performance.slug,
        startsAt: performance.startsAt,
        eventId: event.id,
        eventSlug: event.slug,
        title: event.title,
      })
      .from(performance)
      .innerJoin(event, eq(event.id, performance.eventId))
      .where(liveAround(now))
      .orderBy(asc(performance.startsAt), asc(performance.id))
      .limit(UPCOMING),
  ]);
  const sales = new Map(
    await Promise.all([...new Set(next.map((p) => p.eventId))].map(async (id) => [id, await eventSales(id, now)] as const)),
  );
  return {
    revenueCents: (paid?.cents ?? 0) - (back?.cents ?? 0),
    tickets: tickets?.n ?? 0,
    orders: orders?.n ?? 0,
    attention,
    upcoming: next.map((p) => {
      const s = sales.get(p.eventId)?.performances.get(p.id);
      return {
        eventTitle: p.title,
        eventSlug: p.eventSlug,
        date: p.slug,
        startsAt: p.startsAt,
        tickets: s?.tickets ?? 0,
        free: s ? s.free : 0,
      };
    }),
  };
}
