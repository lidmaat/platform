import { and, asc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { LIVE_WINDOW_MS } from "@/core/events";
import { type LocalizedText } from "@/core/text";
import { db } from "@/db";
import { event, order, payment, performance, refund, ticket } from "@/db/schema";
import { countNeedingAttention } from "./admin";
import { eventSales } from "./event-sales";

// The Tickets part of the admin overview (/dashboard): the totals, what needs a person, and the next dates.

export type UpcomingDate = {
  eventTitle: LocalizedText;
  eventSlug: string;
  date: string;
  startsAt: Date;
  tickets: number;
  free: number;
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
      .where(
        and(
          inArray(event.status, ["published", "closed"]),
          eq(performance.status, "scheduled"),
          // Still on today: a date stays here until six hours after it started.
          gte(performance.startsAt, new Date(now.getTime() - LIVE_WINDOW_MS)),
        ),
      )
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
        free: s?.free ?? 0,
      };
    }),
  };
}
