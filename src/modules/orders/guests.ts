import { and, asc, eq, sql } from "drizzle-orm";
import { createTranslator } from "use-intl/core";
import { toCsv } from "@/core/csv";
import type { Locale } from "@/core/locale";
import { centsToInput } from "@/core/money";
import { ticketShares } from "@/core/payments";
import { type OrderChannel } from "@/core/orders";
import { type LocalizedText, resolveText } from "@/core/text";
import { db } from "@/db";
import { event, order, orderLine, performance, seat, ticket, ticketType } from "@/db/schema";
import en from "@/i18n/messages/en.json";
import nl from "@/i18n/messages/nl.json";
import { getRegional } from "@/modules/organization";
import { checkedInAt, seatColumns, type SeatLabel, seatOf, ticketsFor } from "./shared";

// Who comes to one date, a row per ticket (design doc 05 §7): for the CSV export and the name cards. Only the valid
// tickets of confirmed orders, by the buyer's name and then by seat, as the list at the door.

const MESSAGES = { nl, en };

export type Guest = {
  ticketId: string;
  orderId: string;
  orderNumber: string;
  firstName: string;
  lastName: string;
  /** The name on the ticket, when it is not in the buyer's name. */
  attendeeName: string | null;
  email: string | null;
  phone: string | null;
  channel: OrderChannel;
  ticketTypeName: LocalizedText;
  seat: SeatLabel;
  priceCents: number;
  checkedInAt: Date | null;
};

export type GuestList = {
  eventSlug: string;
  performanceSlug: string;
  eventTitle: LocalizedText;
  startsAt: Date;
  guests: Guest[];
};

export async function listGuests(performanceId: string): Promise<GuestList | null> {
  const [found] = await db()
    .select({ eventSlug: event.slug, performanceSlug: performance.slug, eventTitle: event.title, startsAt: performance.startsAt })
    .from(performance)
    .innerJoin(event, eq(event.id, performance.eventId))
    .where(eq(performance.id, performanceId));
  if (!found) return null;
  const rows = await db()
    .select({
      ticketId: ticket.id,
      orderId: order.id,
      orderNumber: order.number,
      firstName: order.buyerFirstName,
      lastName: order.buyerLastName,
      attendeeName: ticket.attendeeName,
      email: order.buyerEmail,
      phone: order.buyerPhone,
      channel: order.channel,
      ticketTypeName: ticketType.name,
      ...seatColumns,
      lineCents: orderLine.totalCents,
      quantity: orderLine.quantity,
      // The place in its line decides its price to the cent, as on the order page.
      persons: sql<number>`case when ${orderLine.seatId} is null then ${ticketType.persons} else 1 end`,
      place: sql<number>`(select count(*)::int from ticket o where o.order_line_id = ${orderLine.id}
        and (o.created_at, o.id) < (${ticket.createdAt}, ${ticket.id}))`,
      checkedInAt: checkedInAt([performanceId]),
    })
    .from(ticket)
    .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .innerJoin(ticketType, eq(ticketType.id, ticket.ticketTypeId))
    .leftJoin(seat, eq(seat.id, ticket.seatId))
    .where(and(await ticketsFor(db(), [performanceId]), eq(ticket.status, "valid"), eq(order.status, "confirmed")))
    .orderBy(asc(order.buyerLastName), asc(order.buyerFirstName), asc(order.number), asc(seat.sortOrder), asc(ticket.id));
  return {
    ...found,
    guests: rows.map((r) => ({
      ticketId: r.ticketId,
      orderId: r.orderId,
      orderNumber: r.orderNumber ?? "",
      firstName: r.firstName ?? "",
      lastName: r.lastName ?? "",
      attendeeName: r.attendeeName,
      email: r.email,
      phone: r.phone,
      channel: r.channel,
      ticketTypeName: r.ticketTypeName,
      seat: seatOf(r),
      priceCents: ticketShares(r.lineCents, r.quantity, r.persons)[r.place]!,
      checkedInAt: r.checkedInAt,
    })),
  };
}

/** The guest list of a date as a CSV file, with the column names in `locale`. Null when the date does not exist. */
export async function guestsCsv(performanceId: string, locale?: Locale): Promise<{ filename: string; csv: string } | null> {
  const [list, regional] = await Promise.all([listGuests(performanceId), getRegional()]);
  if (!list) return null;
  const lang = locale ?? regional.defaultLocale;
  const t = createTranslator({ locale: lang, messages: MESSAGES[lang], namespace: "guestExport" });
  const channel = createTranslator({ locale: lang, messages: MESSAGES[lang], namespace: "orders.channel" });
  const checkedIn = new Intl.DateTimeFormat(lang, { dateStyle: "short", timeStyle: "short", timeZone: regional.timezone });
  // A spreadsheet in Dutch reads 12,50 as a number, one in English 12.50.
  const money = (cents: number) => (lang === "nl" ? centsToInput(cents) : centsToInput(cents).replace(",", "."));
  const header = [
    t("order"),
    t("lastName"),
    t("firstName"),
    t("attendeeName"),
    t("email"),
    t("phone"),
    t("ticketType"),
    t("row"),
    t("seat"),
    t("price"),
    t("channel"),
    t("checkedIn"),
  ];
  const rows = list.guests.map((g) => [
    g.orderNumber,
    g.lastName,
    g.firstName,
    g.attendeeName,
    g.email,
    g.phone,
    resolveText(g.ticketTypeName, lang, regional.defaultLocale),
    g.seat ? (g.seat.groupKind === "table" ? t("table", { table: g.seat.groupLabel }) : g.seat.groupLabel) : null,
    g.seat?.label,
    money(g.priceCents),
    channel(g.channel),
    g.checkedInAt ? checkedIn.format(g.checkedInAt) : null,
  ]);
  return { filename: `${list.eventSlug}-${list.performanceSlug}.csv`, csv: toCsv(header, rows) };
}
