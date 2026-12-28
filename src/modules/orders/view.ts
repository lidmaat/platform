import { and, asc, desc, eq, sql } from "drizzle-orm";
import { type EntryTimes, type PassDate, renameUntil, ticketUsedUp } from "@/core/events";
import { passDatesOfTypes, shownPassDates } from "@/modules/events/places";
import { type Locale } from "@/core/locale";
import { type OrderStatus } from "@/core/orders";
import { type LocalizedText } from "@/core/text";
import { db } from "@/db";
import {
  event,
  order,
  orderLine,
  payment,
  performance,
  seat,
  subscription,
  ticket,
  ticketType,
  ticketTypePerformance,
  venue,
} from "@/db/schema";
import { type PaymentStatus } from "@/core/payments";
import { discountsOfOrder } from "./discounts";
import { extrasOfOrder } from "./extras";
import { ticketQr } from "./ticket-code";
import { fullName, seatColumns, type SeatLabel, seatOf, visitsOf } from "./shared";
import { getRegional } from "@/modules/organization";
import { hashToken } from "@/server/seal";

// An order as its buyer reads it on `/t/<token>` (design doc 05 §3, step 7): who has the secret, sees it.

type OrderLineView = {
  eventTitle: LocalizedText;
  eventSlug: string;
  performanceSlug: string;
  startsAt: Date;
  /** A pass or a seat of a subscription: all the dates it is for; `startsAt` is then only one of them. */
  passDates: PassDate[] | null;
  /** Set: this seat is for a whole subscription, which `eventTitle` then names. */
  subscriptionSlug: string | null;
  ticketTypeName: LocalizedText;
  /** Tickets: a family ticket without seats is one, for `persons` people. */
  quantity: number;
  persons: number;
  seat: SeatLabel;
  /** Before discounts. */
  priceCents: number;
};

export type OrderTicketView = {
  code: string;
  /** What the QR code of the ticket holds (signed). */
  qr: string;
  venueName: string | null;
  doorsOpenAt: Date | null;
  valid: boolean;
  /** Whose ticket it is, when the ticket type asks; else it is in the buyer's name. */
  attendeeName: string | null;
  /** The buyer may still change that name. */
  canRename: boolean;
  eventTitle: LocalizedText;
  startsAt: Date;
  /** A pass: all the dates it is for; `startsAt` is then only the one it was chosen on. */
  passDates: PassDate[] | null;
  ticketTypeName: LocalizedText;
  /** It went in and does not go in again: the page blurs its QR code. */
  usedUp: boolean;
  /** A card for a number of visits: how many, and how many were used. */
  visits: { total: number; used: number } | null;
  seat: SeatLabel;
} & EntryTimes;

/** One bought extra, with the code it is handed out with. */
export type OrderExtraView = { code: string; qr: string; name: LocalizedText; valid: boolean; handedOutAt: Date | null };

/** The latest attempt to pay: what the page says about paying. */
type OrderPaymentView = { status: PaymentStatus; checkoutUrl: string | null; qrPayload: string | null; expiresAt: Date | null };

export type OrderView = {
  number: string;
  status: OrderStatus;
  locale: Locale;
  buyerName: string;
  buyerEmail: string;
  /** What came off the prices of the lines. */
  discounts: { name: LocalizedText; code: string | null; amountCents: number }[];
  totalCents: number;
  /** Until when an order awaiting payment keeps its seats. */
  expiresAt: Date | null;
  lines: OrderLineView[];
  payment: OrderPaymentView | null;
  /** Made when the order is confirmed; empty before. */
  tickets: OrderTicketView[];
  /** What was bought next to the tickets; `items` are made with the tickets. */
  extras: { name: LocalizedText; quantity: number; priceCents: number; items: OrderExtraView[] }[];
};

/** The order with this secret, or null. A basket (not ordered yet) is no order. */
export async function findOrder(token: string, now = new Date()): Promise<OrderView | null> {
  const [row] = await db()
    .select()
    .from(order)
    .where(eq(order.accessTokenHash, hashToken(token)));
  if (!row || row.status === "cart" || !row.number) return null;
  const lines = await db()
    .select({
      id: orderLine.id,
      eventTitle: event.title,
      eventSlug: event.slug,
      performanceSlug: performance.slug,
      startsAt: performance.startsAt,
      ticketTypeId: orderLine.ticketTypeId,
      ticketTypeName: ticketType.name,
      quantity: sql<number>`case when ${orderLine.seatId} is null then ${orderLine.quantity} / ${ticketType.persons} else 1 end`,
      persons: ticketType.persons,
      flexDates: ticketType.flexDates,
      familyId: orderLine.familyId,
      seatKey: seat.seatKey,
      ...seatColumns,
      priceCents: sql<number>`${orderLine.totalCents} + ${orderLine.discountCents}`,
      subscriptionSlug: subscription.slug,
      subscriptionName: subscription.name,
    })
    .from(orderLine)
    .innerJoin(performance, eq(performance.id, orderLine.performanceId))
    .innerJoin(event, eq(event.id, performance.eventId))
    .innerJoin(ticketType, eq(ticketType.id, orderLine.ticketTypeId))
    .leftJoin(subscription, eq(subscription.id, ticketType.subscriptionId))
    .leftJoin(seat, eq(seat.id, orderLine.seatId))
    .where(and(eq(orderLine.orderId, row.id), eq(orderLine.kind, "ticket")))
    .orderBy(asc(performance.startsAt), asc(orderLine.createdAt), asc(orderLine.id));
  const tickets =
    row.status === "confirmed"
      ? await db()
          .select({
            code: ticket.code,
            status: ticket.status,
            attendeeName: ticket.attendeeName,
            firstCheckedInAt: ticket.firstCheckedInAt,
            renameable: sql<boolean>`${ticketType.requiresAttendeeName} and ${ticketType.buyerCanRename}`,
            eventTitle: event.title,
            startsAt: performance.startsAt,
            doorsOpenAt: performance.doorsOpenAt,
            venueName: venue.name,
            ticketTypeId: ticket.ticketTypeId,
            ticketTypeName: ticketType.name,
            entryFrom: ticketTypePerformance.entryFrom,
            entryUntil: ticketTypePerformance.entryUntil,
            passScan: ticketType.passScan,
            visits: ticketType.visits,
            visited: visitsOf,
            ...seatColumns,
          })
          .from(ticket)
          .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
          .innerJoin(performance, eq(performance.id, ticket.performanceId))
          .innerJoin(event, eq(event.id, performance.eventId))
          .leftJoin(venue, eq(venue.id, performance.venueId))
          .innerJoin(ticketType, eq(ticketType.id, ticket.ticketTypeId))
          .leftJoin(
            ticketTypePerformance,
            and(eq(ticketTypePerformance.ticketTypeId, ticket.ticketTypeId), eq(ticketTypePerformance.performanceId, ticket.performanceId)),
          )
          .leftJoin(seat, eq(seat.id, ticket.seatId))
          .where(eq(orderLine.orderId, row.id))
          .orderBy(asc(performance.startsAt), asc(ticket.createdAt), asc(ticket.id))
      : [];
  const passes = await passDatesOfTypes(
    db(),
    lines.map((l) => l.ticketTypeId),
  );
  const { timezone } = await getRegional();
  const [paid] = await db().select().from(payment).where(eq(payment.orderId, row.id)).orderBy(desc(payment.createdAt)).limit(1);
  return {
    number: row.number,
    status: row.status,
    locale: row.locale,
    buyerName: fullName(row.buyerFirstName, row.buyerLastName),
    buyerEmail: row.buyerEmail ?? "",
    discounts: await discountsOfOrder(db(), row.id),
    totalCents: row.totalCents,
    expiresAt: row.expiresAt,
    // A seat of a subscription is one line on all its dates, and so is a flex pass.
    lines: [...Map.groupBy(lines, (l) => (l.subscriptionSlug ? l.seatKey : l.flexDates ? l.familyId : l.id)).values()].map(
      ([l, ...others]) => ({
        eventTitle: l!.subscriptionName ?? l!.eventTitle,
        eventSlug: l!.eventSlug,
        performanceSlug: l!.performanceSlug,
        startsAt: l!.startsAt,
        passDates:
          l!.subscriptionSlug || l!.flexDates
            ? [l!, ...others].map(({ startsAt }) => ({ startsAt, entryFrom: null, entryUntil: null }))
            : shownPassDates(passes.get(l!.ticketTypeId!)),
        subscriptionSlug: l!.subscriptionSlug,
        ticketTypeName: l!.ticketTypeName,
        quantity: l!.quantity,
        persons: l!.persons,
        seat: seatOf(l!),
        priceCents: others.reduce((sum, o) => sum + o.priceCents, l!.priceCents),
      }),
    ),
    payment: paid ? { status: paid.status, checkoutUrl: paid.checkoutUrl, qrPayload: paid.qrPayload, expiresAt: paid.expiresAt } : null,
    tickets: tickets.map((t) => ({
      code: t.code,
      qr: ticketQr(t.code),
      venueName: t.venueName,
      doorsOpenAt: t.doorsOpenAt,
      valid: t.status === "valid",
      attendeeName: t.attendeeName,
      canRename:
        t.renameable &&
        t.status === "valid" &&
        t.firstCheckedInAt === null &&
        renameUntil(shownPassDates(passes.get(t.ticketTypeId)) ?? [t], timezone) > now,
      eventTitle: t.eventTitle,
      startsAt: t.startsAt,
      passDates: shownPassDates(passes.get(t.ticketTypeId)),
      ticketTypeName: t.ticketTypeName,
      usedUp: ticketUsedUp({ ...t, timesIn: t.visited, dates: shownPassDates(passes.get(t.ticketTypeId)) }, timezone),
      visits: t.visits === null ? null : { total: t.visits, used: t.visited },
      entryFrom: t.entryFrom,
      entryUntil: t.entryUntil,
      seat: seatOf(t),
    })),
    extras: (await extrasOfOrder(db(), row.id)).map((e) => ({
      name: e.name,
      quantity: e.quantity,
      priceCents: e.totalCents,
      items: e.items.map((i) => ({
        code: i.code,
        qr: ticketQr(i.code),
        name: e.name,
        valid: i.status === "valid",
        handedOutAt: i.handedOutAt,
      })),
    })),
  };
}
