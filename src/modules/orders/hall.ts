import { and, asc, eq, inArray } from "drizzle-orm";
import { type SeatStatus } from "@/core/events";
import { holdExpired } from "@/core/orders";
import { type LocalizedText } from "@/core/text";
import { db } from "@/db";
import { event, order, orderLine, performance, performanceSeat, seat, ticket, ticketType, venue } from "@/db/schema";
import { placesTaken } from "@/modules/events/places";
import { getPerformanceSeats } from "@/modules/events/seating";
import type { Layout } from "@/seating/layout";
import { checkedInAt, fullName, seatColumns, type SeatLabel, seatOf, ticketsFor } from "./shared";

// The live hall of one performance (design doc 05 §7): who sits where, who is in already, and who is still coming. For staff
// with orders.view (the board and the box office too), also at the door during the event.

type HallTicket = {
  id: string;
  orderId: string;
  orderNumber: string;
  buyerName: string;
  /** Who the ticket is for, when it says so. */
  attendeeName: string | null;
  ticketTypeName: LocalizedText;
  seatKey: string | null;
  seat: SeatLabel;
  checkedInAt: Date | null;
};

export type Hall = {
  id: string;
  eventTitle: LocalizedText;
  startsAt: Date;
  venueName: string | null;
  /** The public name of the live room (design doc 02 §2.5): `performance:<event-slug>/<performance-slug>`. */
  room: string;
  seats: {
    layout: Layout;
    planName: string;
    states: Record<string, SeatStatus>;
    /** Why a blocked seat is blocked, when someone said. */
    blockReasons: Record<string, string>;
  } | null;
  /** Seats held by an order that waits for payment (a basket has no buyer yet). */
  holders: Record<string, { orderId: string; number: string; buyerName: string }>;
  /** The valid tickets of confirmed orders: who is coming. */
  tickets: HallTicket[];
  counts: { sold: number; checkedIn: number; held: number; free: number | null; blocked: number };
};

export async function getHall(performanceId: string, now = new Date()): Promise<Hall | null> {
  const [found] = await db()
    .select({ performance, event, venueName: venue.name })
    .from(performance)
    .innerJoin(event, eq(event.id, performance.eventId))
    .leftJoin(venue, eq(venue.id, performance.venueId))
    .where(eq(performance.id, performanceId));
  if (!found) return null;
  const { performance: p, event: e } = found;

  const forThis = await ticketsFor(db(), [performanceId]);
  const [plan, tickets, held] = await Promise.all([
    p.seatingPlanId ? getPerformanceSeats(performanceId) : null,
    db()
      .select({
        id: ticket.id,
        orderId: order.id,
        orderNumber: order.number,
        first: order.buyerFirstName,
        last: order.buyerLastName,
        attendeeName: ticket.attendeeName,
        ticketTypeName: ticketType.name,
        seatKey: seat.seatKey,
        ...seatColumns,
        checkedInAt: checkedInAt([performanceId]),
      })
      .from(ticket)
      .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
      .innerJoin(order, eq(order.id, orderLine.orderId))
      .innerJoin(ticketType, eq(ticketType.id, ticket.ticketTypeId))
      .leftJoin(seat, eq(seat.id, ticket.seatId))
      .where(and(forThis, eq(ticket.status, "valid"), eq(order.status, "confirmed")))
      .orderBy(asc(order.buyerLastName), asc(order.buyerFirstName), asc(seat.sortOrder), asc(ticket.id)),
    db()
      .select({ key: seat.seatKey, orderId: order.id, number: order.number, first: order.buyerFirstName, last: order.buyerLastName })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      .innerJoin(order, eq(order.id, performanceSeat.orderId))
      .where(
        and(
          eq(performanceSeat.performanceId, performanceId),
          eq(performanceSeat.status, "held"),
          inArray(order.status, ["pending_payment"]),
        ),
      ),
  ]);

  // A seat of a basket whose time is over is free, whether or not the sweeper ran (as buyers see it).
  const states: Record<string, SeatStatus> = {};
  const blockReasons: Record<string, string> = {};
  for (const s of plan?.seats ?? []) states[s.key] = s.status;
  if (plan) {
    const live = await db()
      .select({ key: seat.seatKey, holdExpiresAt: performanceSeat.holdExpiresAt })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      .where(and(eq(performanceSeat.performanceId, performanceId), eq(performanceSeat.status, "held")));
    for (const s of live) if (holdExpired(s.holdExpiresAt, now)) states[s.key] = "available";
    for (const s of plan.seats) if (s.status === "blocked" && s.blockReason) blockReasons[s.key] = s.blockReason;
  }

  const counted = Object.values(states);
  const checkedIn = tickets.filter((t) => t.checkedInAt).length;
  let counts: Hall["counts"];
  if (plan?.frozen) {
    counts = {
      sold: tickets.length,
      checkedIn,
      held: counted.filter((s) => s === "held").length,
      free: counted.filter((s) => s === "available").length,
      blocked: counted.filter((s) => s === "blocked").length,
    };
  } else {
    // Free places: what the capacity leaves; null when unlimited.
    const taken = (await placesTaken(db(), [performanceId], now)).get(performanceId) ?? { held: 0, sold: 0 };
    counts = {
      sold: tickets.length,
      checkedIn,
      held: taken.held,
      free: p.seatingPlanId ? 0 : p.capacity === null ? null : Math.max(0, p.capacity - taken.held - taken.sold),
      blocked: 0,
    };
  }

  return {
    id: p.id,
    eventTitle: e.title,
    startsAt: p.startsAt,
    venueName: found.venueName ?? null,
    room: `performance:${e.slug}/${p.slug}`,
    seats: plan?.frozen ? { layout: plan.layout, planName: plan.planName, states, blockReasons } : null,
    holders: Object.fromEntries(
      held.map((h) => [h.key, { orderId: h.orderId, number: h.number ?? "", buyerName: fullName(h.first, h.last) }]),
    ),
    tickets: tickets.map((t) => ({
      id: t.id,
      orderId: t.orderId,
      orderNumber: t.orderNumber ?? "",
      buyerName: fullName(t.first, t.last),
      attendeeName: t.attendeeName,
      ticketTypeName: t.ticketTypeName,
      seatKey: t.seatKey,
      seat: seatOf(t),
      checkedInAt: t.checkedInAt,
    })),
    counts,
  };
}
