"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { type LocalizedText, resolveText } from "@/core/text";
import { type Locale } from "@/core/locale";
import { type Layout, listSeats, type SeatInfo } from "@/seating/layout";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SeatMap } from "./seat-map";
import { DefaultsPanel, PlanSizePanel, SeatStylePanel, StageAdd, TemplateForm, ZonesPanel } from "./editor-forms";

// ── The dialogs ─────────────────────────────────────────────────────────────────────────────

// The editor's dialogs: starting from a template, and the settings of the plan
// as a whole (zones, size; later more). They change the layout behind them, so undo works.

export function TemplateDialog({
  open,
  onOpenChange,
  replacing,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  replacing: boolean;
  onApply: (layout: Layout) => void;
}) {
  const t = useTranslations("seatingEditor.template");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription className="sr-only">{t("description")}</DialogDescription>
        </DialogHeader>
        <TemplateForm
          replacing={replacing}
          onApply={(layout) => {
            onApply(layout);
            onOpenChange(false);
          }}
        />
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t("cancel")}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SettingsDialog({
  open,
  onOpenChange,
  layout,
  locale,
  text,
  restored,
  onChange,
  onResize,
  onEditStage,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  layout: Layout;
  locale: Locale;
  text: (value: LocalizedText) => string;
  restored: number;
  onChange: (layout: Layout, group?: string) => void;
  onResize: (layout: Layout) => void;
  /** Close and select the stage, to change it on the plan. */
  onEditStage: () => void;
}) {
  const t = useTranslations("seatingEditor.settings");
  const stage = useTranslations("seatingEditor.stage");
  const zones = useTranslations("seatingEditor.zones");
  const size = useTranslations("seatingEditor.size");
  const defaults = useTranslations("seatingEditor.defaults");
  const seatStyle = useTranslations("seatingEditor.seatStyle");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-4rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <section className="space-y-3" aria-labelledby="settings-stage">
          <h3 id="settings-stage" className="font-semibold">
            {stage("title")}
          </h3>
          {layout.stage ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">{stage(`shapes.${layout.stage.shape}`)}</p>
              <Button type="button" size="sm" variant="outline" onClick={onEditStage}>
                {stage("edit")}
              </Button>
            </div>
          ) : (
            <StageAdd layout={layout} locale={locale} onChange={onChange} />
          )}
        </section>
        <section className="space-y-3 border-t pt-6" aria-labelledby="settings-zones">
          <h3 id="settings-zones" className="font-semibold">
            {zones("title")}
          </h3>
          <ZonesPanel layout={layout} locale={locale} text={text} onChange={onChange} />
        </section>
        <section className="space-y-3 border-t pt-6" aria-labelledby="settings-size">
          <h3 id="settings-size" className="font-semibold">
            {size("title")}
          </h3>
          <PlanSizePanel key={`${layout.width}x${layout.height}:${restored}`} layout={layout} onChange={onResize} />
        </section>
        <section className="space-y-3 border-t pt-6" aria-labelledby="settings-seat-style">
          <h3 id="settings-seat-style" className="font-semibold">
            {seatStyle("title")}
          </h3>
          <SeatStylePanel layout={layout} onChange={onChange} />
        </section>
        <section className="space-y-3 border-t pt-6" aria-labelledby="settings-defaults">
          <h3 id="settings-defaults" className="font-semibold">
            {defaults("title")}
          </h3>
          <DefaultsPanel layout={layout} onChange={onChange} />
        </section>
        <DialogFooter>
          <DialogClose render={<Button />}>{t("done")}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The plan as a buyer will see it: pick seats to try; nothing is sold. */
export function BuyerPreview({
  layout,
  name,
  locale,
  fallback,
  onClose,
}: {
  layout: Layout;
  name: string;
  locale: Locale;
  fallback: Locale;
  onClose: () => void;
}) {
  const t = useTranslations("seatingEditor.buyer");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const seats = useMemo(() => new Map(listSeats(layout).map((s) => [s.key, s])), [layout]);
  const chosen = [...picked].map((k) => seats.get(k)).filter((s): s is SeatInfo => !!s);
  const zoneName = (key: string | null) => {
    const z = layout.zones.find((zone) => zone.key === key);
    return z ? resolveText(z.name, locale, fallback) : "";
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
          <SeatMap
            layout={layout}
            locale={locale}
            fallback={fallback}
            title={name}
            selected={picked}
            onSeatClick={(key) =>
              setPicked((current) => {
                const next = new Set(current);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              })
            }
          />
          <div className="space-y-3 rounded-lg border p-4">
            <h3 className="font-semibold">{t("yourSeats")}</h3>
            {chosen.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("none")}</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {chosen.map((s) => (
                  <li key={s.key} className="flex justify-between gap-2 border-b pb-1.5">
                    <span>
                      {s.groupKind === "row"
                        ? t("rowSeat", { row: s.groupLabel, seat: s.label })
                        : t("tableSeat", { table: s.groupLabel, seat: s.label })}
                    </span>
                    <span className="text-muted-foreground">{zoneName(s.zone)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <DialogFooter>
          <DialogClose render={<Button />}>{t("back")}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
