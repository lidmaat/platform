import { and, asc, desc, eq } from "drizzle-orm";
import { type Locale } from "@/core/locale";
import { type OrderStatus } from "@/core/orders";
import { type LocalizedText } from "@/core/text";
import { db } from "@/db";
import { event, order, orderLine, payment, performance, seat, ticket, ticketType, venue } from "@/db/schema";
import { type PaymentStatus } from "@/core/payments";
import { ticketQr } from "./ticket-code";
import { hashToken } from "./token";

// An order as its buyer reads it on `/t/<token>` (design doc 05 §3, step 7): who has the secret, sees it.

export type OrderLineView = {
  eventTitle: LocalizedText;
  eventSlug: string;
  performanceSlug: string;
  startsAt: Date;
  ticketTypeName: LocalizedText;
  quantity: number;
  /** "Row F, seat 12" is built from these by the page; absent for places without a seat. */
  seat: { groupKind: string; groupLabel: string; label: string } | null;
  totalCents: number;
};

export type OrderTicketView = {
  code: string;
  /** What the QR code of the ticket holds (signed). */
  qr: string;
  venueName: string | null;
  doorsOpenAt: Date | null;
  valid: boolean;
  eventTitle: LocalizedText;
  startsAt: Date;
  ticketTypeName: LocalizedText;
  seat: OrderLineView["seat"];
};

/** The latest attempt to pay: what the page says about paying. */
export type OrderPaymentView = { status: PaymentStatus; checkoutUrl: string | null; qrPayload: string | null; expiresAt: Date | null };

export type OrderView = {
  number: string;
  status: OrderStatus;
  locale: Locale;
  buyerName: string;
  buyerEmail: string;
  totalCents: number;
  /** Until when an order awaiting payment keeps its seats. */
  expiresAt: Date | null;
  lines: OrderLineView[];
  payment: OrderPaymentView | null;
  /** Made when the order is confirmed; empty before. */
  tickets: OrderTicketView[];
};

/** The order with this secret, or null. A basket (not ordered yet) is no order. */
export async function findOrder(token: string): Promise<OrderView | null> {
  const [row] = await db()
    .select()
    .from(order)
    .where(eq(order.accessTokenHash, hashToken(token)));
  if (!row || row.status === "cart" || !row.number) return null;
  const lines = await db()
    .select({
      eventTitle: event.title,
      eventSlug: event.slug,
      performanceSlug: performance.slug,
      startsAt: performance.startsAt,
      ticketTypeName: ticketType.name,
      quantity: orderLine.quantity,
      groupKind: seat.groupKind,
      groupLabel: seat.groupLabel,
      label: seat.label,
      totalCents: orderLine.totalCents,
    })
    .from(orderLine)
    .innerJoin(performance, eq(performance.id, orderLine.performanceId))
    .innerJoin(event, eq(event.id, performance.eventId))
    .innerJoin(ticketType, eq(ticketType.id, orderLine.ticketTypeId))
    .leftJoin(seat, eq(seat.id, orderLine.seatId))
    .where(and(eq(orderLine.orderId, row.id), eq(orderLine.kind, "ticket")))
    .orderBy(asc(performance.startsAt), asc(orderLine.createdAt), asc(orderLine.id));
  const tickets =
    row.status === "confirmed"
      ? await db()
          .select({
            code: ticket.code,
            status: ticket.status,
            eventTitle: event.title,
            startsAt: performance.startsAt,
            doorsOpenAt: performance.doorsOpenAt,
            venueName: venue.name,
            ticketTypeName: ticketType.name,
            groupKind: seat.groupKind,
            groupLabel: seat.groupLabel,
            label: seat.label,
          })
          .from(ticket)
          .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
          .innerJoin(performance, eq(performance.id, ticket.performanceId))
          .innerJoin(event, eq(event.id, performance.eventId))
          .leftJoin(venue, eq(venue.id, performance.venueId))
          .innerJoin(ticketType, eq(ticketType.id, ticket.ticketTypeId))
          .leftJoin(seat, eq(seat.id, ticket.seatId))
          .where(eq(orderLine.orderId, row.id))
          .orderBy(asc(performance.startsAt), asc(ticket.createdAt), asc(ticket.id))
      : [];
  const [paid] = await db().select().from(payment).where(eq(payment.orderId, row.id)).orderBy(desc(payment.createdAt)).limit(1);
  return {
    number: row.number,
    status: row.status,
    locale: row.locale,
    buyerName: `${row.buyerFirstName ?? ""} ${row.buyerLastName ?? ""}`.trim(),
    buyerEmail: row.buyerEmail ?? "",
    totalCents: row.totalCents,
    expiresAt: row.expiresAt,
    lines: lines.map((l) => ({
      eventTitle: l.eventTitle,
      eventSlug: l.eventSlug,
      performanceSlug: l.performanceSlug,
      startsAt: l.startsAt,
      ticketTypeName: l.ticketTypeName,
      quantity: l.quantity,
      seat: l.groupKind ? { groupKind: l.groupKind, groupLabel: l.groupLabel!, label: l.label! } : null,
      totalCents: l.totalCents,
    })),
    payment: paid ? { status: paid.status, checkoutUrl: paid.checkoutUrl, qrPayload: paid.qrPayload, expiresAt: paid.expiresAt } : null,
    tickets: tickets.map((t) => ({
      code: t.code,
      qr: ticketQr(t.code),
      venueName: t.venueName,
      doorsOpenAt: t.doorsOpenAt,
      valid: t.status === "valid",
      eventTitle: t.eventTitle,
      startsAt: t.startsAt,
      ticketTypeName: t.ticketTypeName,
      seat: t.groupKind ? { groupKind: t.groupKind, groupLabel: t.groupLabel!, label: t.label! } : null,
    })),
  };
}
