"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { ScanLineIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { scanSettingsCookie } from "@/core/scan-settings";
import { resolveText } from "@/core/text";
import { type ScanPerformance } from "@/modules/orders";
import { formatDay, formatTime } from "./format";
import { PerformancePicker } from "./performance-picker";
import { defaultPerformanceId } from "./scan-core";
import { ScanMode } from "./scan-mode";

// Re-exported from scan-core.ts so existing imports (index.ts, scan-helpers.test.ts) keep working.
export { defaultPerformanceId, groupPerformancesByEvent, isRepeatScan, performanceValue, resultToColor } from "./scan-core";
export type { LastScan, ScanEventGroup } from "./scan-core";

// The client of /dashboard/tickets/scan (design doc 12 M5.3): first which performance (remembered on this device, like the
// settings page does), then "Start scan mode" opens the scan mode over the whole screen (scan-mode.tsx).

interface ScanClientProps {
  performances: ScanPerformance[];
  /** The performance chosen in the settings (/dashboard/settings/scan), if it is still scannable. */
  initialPerformanceId: string | null;
}

export function ScanClient({ performances, initialPerformanceId }: ScanClientProps) {
  const t = useTranslations("scanMode");
  const ts = useTranslations("scan");
  const locale = useLocale();
  const router = useRouter();
  const [chosenId, setChosenId] = useState<string | null>(initialPerformanceId);
  // Without a saved choice: the running or next upcoming performance.
  const [fallbackId] = useState(() => defaultPerformanceId(performances, new Date()));
  const [scanning, setScanning] = useState(false);
  const performanceId = chosenId ?? fallbackId;
  const performance = performances.find((p) => p.id === performanceId) ?? null;

  const choose = (id: string) => {
    document.cookie = scanSettingsCookie({ performanceId: id }, window.location.protocol === "https:");
    setChosenId(id);
  };

  const start = () => {
    // Full screen needs this tap; a browser that can't (iPhone Safari) just shows the scan mode over the page.
    void document.documentElement.requestFullscreen?.().catch(() => {});
    setScanning(true);
  };

  const stop = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    setScanning(false);
    // The counter on this screen was loaded with the page.
    router.refresh();
  }, [router]);

  return (
    <section aria-labelledby="scan-setup" className="max-w-xl space-y-5 rounded-xl border bg-card p-5">
      <div className="min-w-0">
        <p className="text-sm text-muted-foreground">{ts("scanningFor")}</p>
        <h2 id="scan-setup" className="font-heading text-2xl font-bold">
          {performance ? resolveText(performance.eventTitle, locale, locale) : ts("noPerformance")}
        </h2>
        {performance && (
          <p className="text-lg">
            {formatDay(performance.startsAt, locale)} · {formatTime(performance.startsAt, locale)}
            {performance.venueName && <span className="text-muted-foreground"> · {performance.venueName}</span>}
          </p>
        )}
      </div>

      {performance && (
        <p className="text-lg font-semibold tabular-nums">
          {ts("doorCount", { count: performance.counts.checkedIn, total: performance.counts.valid })}
        </p>
      )}

      <PerformancePicker performances={performances} selectedId={performanceId} onSelect={choose} onOpenChange={() => {}} />

      <Button className="min-h-14 w-full text-lg" disabled={!performance} onClick={start}>
        <ScanLineIcon aria-hidden />
        {t("startMode")}
      </Button>
      <p className="text-sm text-muted-foreground">{t("modeIntro")}</p>

      {scanning && performanceId && <ScanMode performances={performances} performanceId={performanceId} onExit={stop} />}
    </section>
  );
}
