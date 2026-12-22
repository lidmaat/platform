"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { formatDay, formatTime } from "./format";
import { resultToColor, type ApiScanResult } from "./scan-core";

// A scan result in words and colour for the scan mode (scan-mode.tsx): may they go in, and why.

export type ScanColor = "green" | "orange" | "red";

/** The verdict of a scan in words: may they go in, and why (the date it is for, when it was scanned first, …). */
export function useVerdict(): (
  outcome: ApiScanResult,
  performanceStartsAt: Date | null,
) => { color: ScanColor; title: string; reason: string } {
  const t = useTranslations("scanMode");
  const locale = useLocale();
  return useCallback(
    (outcome, performanceStartsAt) => {
      const color = resultToColor(outcome.result);
      const title = t(`verdict.${outcome.result}`);
      let reason: string;
      switch (outcome.result) {
        case "ok":
          reason = performanceStartsAt
            ? t("reason.ok", { day: formatDay(performanceStartsAt, locale), time: formatTime(performanceStartsAt, locale) })
            : t("reason.okNoDate");
          break;
        case "duplicate":
          reason = t("reason.duplicate");
          break;
        case "wrong_performance":
          reason = t("reason.wrong_performance");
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
    [t, locale],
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
  return useCallback((outcome) => (outcome.result === "ok" ? null : t(`whatNow.${outcome.result}`)), [t]);
}
