import { useMemo } from "react";
import { useFormatter } from "next-intl";
import type { Locale } from "@/core/locale";
import { resolveText, type LocalizedText } from "@/core/text";

// Display formatting shared by the parts of the scan page.

/** A seat as "Rij F – 12", or "-" without one. */
export function formatSeat(seat: { groupKind: string; groupLabel: string; label: string } | null): string {
  if (!seat) return "-";
  return `${seat.groupLabel} – ${seat.label}`;
}

/** A ticket type's name in the reader's language. */
export function formatTicketType(ticketType: LocalizedText, locale: Locale): string {
  return resolveText(ticketType, locale, locale);
}

const TIME = { hour: "2-digit", minute: "2-digit" } as const;

/** Dates in the reader's language and the organization's time zone (not the device's: a phone may be set to another one). */
export function useScanDates() {
  const format = useFormatter();
  return useMemo(() => {
    const as = (options: Parameters<typeof format.dateTime>[1] & object) => (date: Date | string) => format.dateTime(new Date(date), options);
    return {
      /** "20:00" */
      time: as(TIME),
      /** "vr 13 dec" */
      day: as({ weekday: "short", day: "numeric", month: "short" }),
      /** "14 mrt 2027, 20:00" */
      dateTime: as({ year: "numeric", month: "short", day: "numeric", ...TIME }),
    };
  }, [format]);
}
