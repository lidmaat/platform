"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { resolveText } from "@/core/text";
import { useEntryText, useScanDates } from "./format";
import { resultToColor, type ApiScanResult } from "./scan-core";

// A scan result in words and colour for the scan mode (scan-mode.tsx): may they go in, and why.

export type ScanColor = "green" | "orange" | "red";

/** The verdict of a scan in words: may they go in, and why (the date it is for, when it was scanned first, …). */
export function useVerdict(): (
  outcome: ApiScanResult,
  performanceStartsAt: Date | null,
) => { color: ScanColor; title: string; reason: string } {
  const t = useTranslations("scanMode");
  const dates = useScanDates();
  const entryOf = useEntryText();
  const locale = useLocale();
  return useCallback(
    (outcome, performanceStartsAt) => {
      const color = resultToColor(outcome.result);
      const title = t(`verdict.${outcome.result}`);
      let reason: string;
      switch (outcome.result) {
        case "ok":
          reason =
            outcome.ticket.passScan === "once"
              ? t("reason.okOnce")
              : outcome.ticket.visits
                ? t("reason.okVisits", { count: outcome.ticket.visits.left })
                : performanceStartsAt
                  ? t("reason.ok", { day: dates.day(performanceStartsAt), time: dates.time(performanceStartsAt) })
                  : t("reason.okNoDate");
          break;
        case "reentry":
          reason = t("reason.reentry", { day: dates.day(outcome.firstCheckedIn.at), time: dates.time(outcome.firstCheckedIn.at) });
          break;
        case "duplicate":
          reason = t("reason.duplicate");
          break;
        case "wrong_performance":
          reason = t("reason.wrong_performance");
          break;
        case "no_visits_left":
          reason = t("reason.no_visits_left", { count: outcome.ticket.visits?.total ?? 0 });
          break;
        case "outside_hours":
          reason = entryOf(outcome.entry);
          break;
        case "cancelled":
          reason = outcome.ticketStatus === "valid" ? t("reason.performanceCancelled") : t("reason.cancelled");
          break;
        case "extra_ok":
        case "extra_cancelled":
          reason = t(`reason.${outcome.result}`);
          break;
        case "extra_duplicate":
          reason = t("reason.extra_duplicate", { day: dates.day(outcome.handedOut.at), time: dates.time(outcome.handedOut.at) });
          break;
        case "extra_other_event":
          reason = t("reason.extra_other_event", { event: resolveText(outcome.eventTitle, locale, locale) });
          break;
        case "invalid":
          reason = t("reason.invalid");
          break;
      }
      return { color, title, reason };
    },
    [t, dates, entryOf, locale],
  );
}

/** Background, text and soft tint per verdict color (signal colors of globals.css). */
export const COLOR_CLASSES: Record<ScanColor, { solid: string; soft: string }> = {
  green: { solid: "bg-success text-white", soft: "bg-success-soft text-success" },
  orange: { solid: "bg-warning text-white", soft: "bg-warning-soft text-warning" },
  red: { solid: "bg-danger text-white", soft: "bg-danger-soft text-danger" },
};

/** The "what now?" hint for a result that is not a plain yes. */
export function useWhatNow(): (outcome: ApiScanResult) => string | null {
  const t = useTranslations("scanMode");
  return useCallback(
    (outcome) =>
      outcome.result === "ok" || outcome.result === "reentry" || outcome.result === "extra_ok" ? null : t(`whatNow.${outcome.result}`),
    [t],
  );
}
