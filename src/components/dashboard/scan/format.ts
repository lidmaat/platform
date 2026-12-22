import type { Locale } from "@/core/locale";
import { resolveText, type LocalizedText } from "@/core/text";

// Display formatting shared by the scan page and the scan settings page.

/** A date and time in the reader's language, e.g. "14 mrt 2027, 20:00". */
export function formatDate(date: Date | string, locale: Locale): string {
  const dateObj = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(dateObj);
}

/** A seat as "Rij F – 12", or "-" without one. */
export function formatSeat(seat: { groupKind: string; groupLabel: string; label: string } | null): string {
  if (!seat) return "-";
  return `${seat.groupLabel} – ${seat.label}`;
}

/** A ticket type's name in the reader's language. */
export function formatTicketType(ticketType: LocalizedText, locale: Locale): string {
  return resolveText(ticketType, locale, locale);
}

/** "20:00" in the reader's language. */
export function formatTime(date: Date | string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date(date));
}

/** "vr 13 dec" in the reader's language. */
export function formatDay(date: Date | string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" }).format(new Date(date));
}
