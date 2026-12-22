"use client";

import { useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { isLocale, DEFAULT_LOCALE } from "@/core/locale";
import { resolveText } from "@/core/text";
import { cn } from "@/lib/utils";
import { type ScanPerformance } from "@/modules/orders";
import { formatDate } from "./format";
import { splitByToday } from "./scan-core";

// Choosing the date to scan for, on the scan page itself (design doc 12 M5.3): at the door a matinee and an evening show, or
// two events, follow each other, and going to the settings and back would stop the camera. The camera keeps running
// behind this list, but it scans nothing while the list is open.

export function PerformancePicker({
  performances,
  selectedId,
  onSelect,
  onOpenChange,
}: {
  performances: ScanPerformance[];
  selectedId: string | null;
  onSelect: (performanceId: string) => void;
  /** Tells the scanner to hold still while the list is open. */
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("scan");
  const localeName = useLocale();
  const locale = isLocale(localeName) ? localeName : DEFAULT_LOCALE;
  const [open, setOpen] = useState(false);
  const currentButton = useRef<HTMLButtonElement>(null);
  const change = (next: boolean) => {
    setOpen(next);
    onOpenChange(next);
  };
  // Nothing to choose: no performance, or only the one already chosen.
  if (performances.length === 0 || (performances.length === 1 && performances[0]!.id === selectedId)) return null;

  const { today, later } = splitByToday(performances, new Date());
  const section = (title: string, list: ScanPerformance[]) =>
    list.length > 0 && (
      <section className="space-y-2">
        <h3 className="text-sm font-medium text-muted-foreground">{title}</h3>
        <ul className="space-y-2">
          {list.map((p) => {
            const current = p.id === selectedId;
            return (
              <li key={p.id}>
                <button
                  type="button"
                  aria-current={current || undefined}
                  ref={current ? currentButton : undefined}
                  onClick={() => {
                    if (!current) onSelect(p.id);
                    change(false);
                  }}
                  className={cn(
                    "flex min-h-11 w-full items-center gap-3 rounded-lg border px-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                    current && "border-primary bg-primary/5",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{resolveText(p.eventTitle, locale, locale)}</span>
                    <span className="block text-sm text-muted-foreground">
                      {formatDate(p.startsAt, locale)}
                      {p.venueName && ` · ${p.venueName}`}
                    </span>
                  </span>
                  <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
                    {t("counter", { count: p.counts.checkedIn, total: p.counts.valid })}
                  </span>
                  {current && (
                    <>
                      <CheckIcon aria-hidden className="size-5 shrink-0 text-primary" />
                      <span className="sr-only">{t("pickerCurrent")}</span>
                    </>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    );

  return (
    <>
      <Button type="button" variant="outline" className="min-h-11" onClick={() => change(true)}>
        {t("changePerformance")}
      </Button>
      <Dialog open={open} onOpenChange={change}>
        <DialogContent initialFocus={currentButton} className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("pickerTitle")}</DialogTitle>
            <DialogDescription>{t("pickerDescription")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {section(t("pickerToday"), today)}
            {section(t("pickerLater"), later)}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
