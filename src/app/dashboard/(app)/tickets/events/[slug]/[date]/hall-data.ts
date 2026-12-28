import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { DEFAULT_LOCALE, isLocale } from "@/core/locale";
import { resolveText } from "@/core/text";
import { getHall } from "@/modules/orders";
import { getLocaleSettings } from "@/modules/organization/request";
import { type HallTicket } from "./hall-map";

/** The hall of a performance, with its tickets in words for the viewer (seat names, times, ticket types). */
export async function hallFor(performanceId: string) {
  const [hall, tMap, format, localeName, { fallback, timeZone }] = await Promise.all([
    getHall(performanceId),
    getTranslations("seatMap"),
    getFormatter(),
    getLocale(),
    getLocaleSettings(),
  ]);
  const locale = isLocale(localeName) ? localeName : DEFAULT_LOCALE;
  if (!hall) return null;
  const tickets: HallTicket[] = hall.tickets.map((tk) => ({
    id: tk.id,
    orderId: tk.orderId,
    orderNumber: tk.orderNumber,
    buyerName: tk.buyerName,
    attendeeName: tk.attendeeName === tk.buyerName ? null : tk.attendeeName,
    ticketType: resolveText(tk.ticketTypeName, locale, fallback),
    seatKey: tk.seatKey,
    seat: tk.seat
      ? tk.seat.groupKind === "table"
        ? tMap("tableSeat", { seat: tk.seat.label })
        : tMap("rowSeat", { row: tk.seat.groupLabel, seat: tk.seat.label })
      : null,
    checkedIn: tk.checkedInAt ? format.dateTime(tk.checkedInAt, { timeStyle: "short", timeZone }) : null,
  }));
  return { hall, tickets, locale, fallback };
}
