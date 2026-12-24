"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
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
        case "outside_hours":
          reason = entryOf(outcome.entry);
          break;
        case "cancelled":
          reason = outcome.ticketStatus === "valid" ? t("reason.performanceCancelled") : t("reason.cancelled");
          break;
        case "invalid":
          reason = t("reason.invalid");
          break;
      }
      return { color, title, reason };
    },
    [t, dates, entryOf],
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
  return useCallback((outcome) => (outcome.result === "ok" || outcome.result === "reentry" ? null : t(`whatNow.${outcome.result}`)), [t]);
}
