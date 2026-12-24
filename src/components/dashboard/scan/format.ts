import { useCallback, useMemo } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { entryText } from "@/core/events";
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
const DAY = { weekday: "short", day: "numeric", month: "short" } as const;
const DATE_TIME = { year: "numeric", month: "short", day: "numeric", ...TIME } as const;

/** Dates in the reader's language and the organization's time zone (not the device's: a phone may be set to another one). */
export function useScanDates() {
  const format = useFormatter();
  return useMemo(
    () => ({
      /** "20:00" */
      time: (date: Date | string) => format.dateTime(new Date(date), TIME),
      /** "vr 13 dec" */
      day: (date: Date | string) => format.dateTime(new Date(date), DAY),
      /** "14 mrt 2027, 20:00" */
      dateTime: (date: Date | string) => format.dateTime(new Date(date), DATE_TIME),
    }),
    [format],
  );
}

/** "Toegang van 18:00 tot 02:00", for a ticket scanned outside its entry times. */
export function useEntryText() {
  const t = useTranslations("public.entry");
  const { time } = useScanDates();
  return useCallback(
    ({ from, until }: { from: string | null; until: string | null }) =>
      entryText({ entryFrom: from && time(from), entryUntil: until && time(until) }, t) ?? "",
    [t, time],
  );
}
