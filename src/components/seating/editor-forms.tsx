"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type Locale } from "@/core/locale";
import { rectangularHall, rowDefaults } from "@/seating/edit";
import { snap, findGroup } from "@/seating/items";
import { addZone, deleteZone, fitPlan, resizePlan, setRowDefaults, setSeatStyle, setStage, updateZone } from "@/seating/modify";
import { type Layout, type Numbering, SEAT_STYLES, seatsPerZone, type Stage } from "@/seating/layout";
import { issueTarget, type LayoutIssue, type LayoutWarning } from "@/seating/rules";
import { faintOnPlan, SeatGlyph } from "./plan-drawing";
import { cn } from "@/lib/utils";
import { CheckField, NumberField, NumberingField, type OnChange, SelectField, SliderField, type Text } from "./editor-fields";
import { StageShapeField } from "./editor-inspectors";

// The forms of the seating plan editor, without the frame: the editor puts them in its sidebar sections
// and dialogs. Each form turns its fields into one of the pure edits in src/seating/edit.ts and hands the
// new layout back.

export function TemplateForm({ replacing, onApply }: { replacing: boolean; onApply: (layout: Layout) => void }) {
  const t = useTranslations("seatingEditor.template");
  const [rows, setRows] = useState("10");
  const [perRow, setPerRow] = useState("16");
  const [aisle, setAisle] = useState(true);
  const [stage, setStage] = useState<"top" | "bottom">("top");
  const [numbering, setNumbering] = useState<Numbering>("left-to-right");
  return (
    <div className="space-y-3">
      <p className="text-pretty text-sm text-muted-foreground">{t("description")}</p>
      {replacing && <p className="rounded-md border border-warning/60 bg-warning-soft p-2 text-sm">{t("replaces")}</p>}
      <div className="grid grid-cols-2 gap-2">
        <NumberField apply="text" id="tpl-rows" label={t("rows")} min={1} max={100} value={rows} onChange={setRows} />
        <NumberField apply="text" id="tpl-per-row" label={t("perRow")} min={1} max={100} value={perRow} onChange={setPerRow} />
      </div>
      <NumberingField id="tpl-numbering" label={t("numbering")} value={numbering} onChange={setNumbering} />
      <SelectField
        id="tpl-stage"
        label={t("stage")}
        value={stage}
        options={[
          { value: "top", label: t("stageTop") },
          { value: "bottom", label: t("stageBottom") },
        ]}
        onChange={setStage}
      />
      <CheckField label={t("middleAisle")} checked={aisle} onChange={setAisle} />
      <Button
        type="button"
        size="sm"
        className="w-full"
        onClick={() =>
          onApply(rectangularHall({ rows: Number(rows) || 1, seatsPerRow: Number(perRow) || 1, middleAisle: aisle, stage, numbering }))
        }
      >
        {t("apply")}
      </Button>
    </div>
  );
}

/** Seat width and row pitch for new rows. */
export function DefaultsPanel({ layout, onChange }: { layout: Layout; onChange: OnChange }) {
  const t = useTranslations("seatingEditor.defaults");
  const d = rowDefaults(layout);
  return (
    <div className="space-y-3">
      <SliderField
        id="defaults-seat"
        label={t("seatWidth")}
        value={d.seatWidth}
        min={40}
        max={80}
        unit="cm"
        onChange={(seatWidth) => onChange(setRowDefaults(layout, { seatWidth }), "defaults:seat")}
      />
      <SliderField
        id="defaults-pitch"
        label={t("rowPitch")}
        value={d.rowPitch}
        min={70}
        max={130}
        step={2}
        unit="cm"
        onChange={(rowPitch) => onChange(setRowDefaults(layout, { rowPitch }), "defaults:pitch")}
      />
      <p className="text-pretty text-xs text-muted-foreground">{t("hint")}</p>
    </div>
  );
}

/** How seats look: two big cards, each with an example, so the choice is clear at a glance. */
export function SeatStylePanel({ layout, onChange }: { layout: Layout; onChange: OnChange }) {
  const t = useTranslations("seatingEditor.seatStyle");
  const current = layout.seatStyle ?? "round";
  return (
    <div className="space-y-3">
      <div role="group" aria-label={t("title")} className="grid grid-cols-2 gap-3">
        {SEAT_STYLES.map((style) => {
          const on = current === style;
          return (
            <button
              key={style}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(setSeatStyle(layout, style), "seatStyle")}
              className={cn(
                "flex flex-col items-center gap-2 rounded-lg border-2 p-3 text-sm outline-none transition-[scale,border-color] duration-150 ease-out active:scale-[0.97] motion-reduce:transition-none focus-visible:ring-3 focus-visible:ring-ring/50",
                on ? "border-brand-dark font-semibold" : "border-border hover:border-foreground/30",
              )}
            >
              <svg viewBox="0 0 160 64" className="h-16 w-40" aria-hidden>
                {[28, 80, 132].map((x, i) => (
                  <SeatGlyph key={x} seat={{ x, y: 32, label: String(i + 1) }} fill="var(--brand)" style={style} />
                ))}
              </svg>
              {t(`styles.${style}`)}
            </button>
          );
        })}
      </div>
      <p className="text-pretty text-xs text-muted-foreground">{t("hint")}</p>
    </div>
  );
}

/** The price zones: name, color, how many seats; add and remove. */
export function ZonesPanel({ layout, locale, text, onChange }: { layout: Layout; locale: Locale; text: Text; onChange: OnChange }) {
  const t = useTranslations("seatingEditor.zones");
  const counts = seatsPerZone(layout);
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">{t("description")}</p>
      {layout.zones.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <ul className="space-y-2">
          {layout.zones.map((z) => {
            const name = text(z.name) || z.key;
            const faint = faintOnPlan(z.color);
            return (
              <li key={z.key} className="space-y-1">
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label={t("color", { name })}
                    aria-describedby={faint ? `zone-faint-${z.key}` : undefined}
                    className="size-10 shrink-0 cursor-pointer rounded-md border bg-background p-1"
                    value={z.color}
                    onChange={(e) => onChange(updateZone(layout, z.key, { color: e.target.value }), `zone-color:${z.key}`)}
                  />
                  <Input
                    aria-label={t("name")}
                    value={z.name[locale] ?? ""}
                    placeholder={name}
                    maxLength={100}
                    onChange={(e) =>
                      onChange(updateZone(layout, z.key, { name: { ...z.name, [locale]: e.target.value } }), `zone-name:${z.key}`)
                    }
                  />
                  <span
                    className="w-10 shrink-0 text-right text-xs text-muted-foreground tabular-nums"
                    title={t("seatCount", { count: counts.get(z.key) ?? 0 })}
                  >
                    {counts.get(z.key) ?? 0}
                  </span>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t("delete", { name })}
                    title={t("delete", { name })}
                    onClick={() => onChange(deleteZone(layout, z.key))}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
                {faint && (
                  <p id={`zone-faint-${z.key}`} className="text-xs text-warning">
                    {t("faint")}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="w-full"
        disabled={layout.zones.length >= 50}
        onClick={() => onChange(addZone(layout, { [locale]: t("newName", { n: layout.zones.length + 1 }) }).layout)}
      >
        <PlusIcon />
        {t("add")}
      </Button>
      <p className="text-xs text-muted-foreground">{t("deleteHint")}</p>
    </div>
  );
}

/** Width and height of the plan, or fit it around what is on it. */
export function PlanSizePanel({ layout, onChange }: { layout: Layout; onChange: OnChange }) {
  const t = useTranslations("seatingEditor.size");
  const [width, setWidth] = useState(String(layout.width / 100));
  const [height, setHeight] = useState(String(layout.height / 100));
  const cm = (value: string, fallback: number) =>
    Number.isFinite(Number(value)) && value.trim() !== "" ? Math.round(Number(value) * 100) : fallback;
  return (
    <div className="space-y-3">
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          onChange(resizePlan(layout, cm(width, layout.width), cm(height, layout.height)));
        }}
      >
        <div className="grid grid-cols-2 gap-2">
          <NumberField apply="text" id="size-width" label={t("width")} min={1} max={100} step={0.1} value={width} onChange={setWidth} />
          <NumberField apply="text" id="size-height" label={t("height")} min={1} max={100} step={0.1} value={height} onChange={setHeight} />
        </div>
        <div className="flex gap-2">
          <Button type="submit" size="sm" variant="outline" className="flex-1">
            {t("apply")}
          </Button>
          <Button type="button" size="sm" variant="outline" className="flex-1" onClick={() => onChange(fitPlan(layout))}>
            {t("fit")}
          </Button>
        </div>
      </form>
      <p className="text-pretty text-xs text-muted-foreground">{t("hint")}</p>
    </div>
  );
}

const SHOWN_ISSUES = 20;

function warningText(t: ReturnType<typeof useTranslations<"seatingEditor.check">>, w: LayoutWarning): string {
  if (w.code === "rows_too_close") return t("warnings.rows_too_close", { a: w.rows[0], b: w.rows[1], distance: w.distance });
  if (w.code === "narrow_seats") return t("warnings.narrow_seats", { row: w.row, width: w.width });
  return t("warnings.long_row", { row: w.row, seats: w.seats });
}

/** What still has to be fixed before the plan can be used, with a way to each spot. */
export function CheckPanel({
  layout,
  issues,
  warnings,
  onShow,
}: {
  layout: Layout;
  issues: LayoutIssue[];
  warnings: LayoutWarning[];
  onShow: (target: { item?: string; seat?: string }) => void;
}) {
  const t = useTranslations("seatingEditor.check");
  const where = (issue: LayoutIssue) => {
    const target = issueTarget(layout, issue);
    const group = target.item ? findGroup(layout, target.item) : undefined;
    const seat = target.seat ? group?.seats.find((s) => s.key === target.seat) : undefined;
    if (group && seat) return t(group.kind === "row" ? "rowSeat" : "tableSeat", { group: group.label, seat: seat.label });
    if (group) return t(group.kind === "row" ? "row" : "table", { group: group.label });
    if (target.item) return t("shape");
    return null;
  };
  return (
    <div className="space-y-3">
      {issues.length === 0 ? (
        <p className="text-sm">{t("ready")}</p>
      ) : (
        <>
          <p className="text-sm">{t("count", { count: issues.length })}</p>
          <ul className="space-y-1 text-sm">
            {issues.slice(0, SHOWN_ISSUES).map((issue, i) => {
              const target = issueTarget(layout, issue);
              const place = where(issue);
              return (
                <li key={`${issue.code}-${issue.path}-${i}`} className="flex items-start justify-between gap-2">
                  <span>
                    {place && <span className="font-medium">{place}: </span>}
                    {t(`codes.${issue.code}`)}
                  </span>
                  {(target.item || target.seat) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="relative h-7 shrink-0 px-2 before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-['']"
                      onClick={() => onShow(target)}
                    >
                      {t("show")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {issues.length > SHOWN_ISSUES && (
            <p className="text-xs text-muted-foreground">{t("more", { count: issues.length - SHOWN_ISSUES })}</p>
          )}
        </>
      )}
      <p className="text-pretty text-xs text-muted-foreground">{t("hint")}</p>
      {warnings.length > 0 && (
        <div className="space-y-2 border-t pt-3">
          <p className="text-sm font-medium">{t("warningsTitle")}</p>
          <ul className="space-y-1 text-sm">
            {warnings.map((w, i) => {
              const target = issueTarget(layout, { code: "no_seats", path: w.path });
              return (
                <li key={`${w.code}-${w.path}-${i}`} className="flex items-start justify-between gap-2">
                  <span className="text-warning">{warningText(t, w)}</span>
                  {target.item && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="relative h-7 shrink-0 px-2 before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-['']"
                      onClick={() => onShow(target)}
                    >
                      {t("show")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted-foreground">{t("warningsHint")}</p>
        </div>
      )}
    </div>
  );
}

/** Adds the stage: its shape and which wall it stands against. */
export function StageAdd({ layout, locale, onChange }: { layout: Layout; locale: Locale; onChange: OnChange }) {
  const t = useTranslations("seatingEditor.add");
  const [shape, setShape] = useState<Stage["shape"]>("arc");
  const [side, setSide] = useState<"top" | "bottom">("top");
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <StageShapeField id="stage-add-shape" value={shape} onChange={setShape} />
        <SelectField
          id="stage-add-side"
          label={t("stageSide")}
          value={side}
          options={[
            { value: "top", label: t("stageTop") },
            { value: "bottom", label: t("stageBottom") },
          ]}
          onChange={setSide}
        />
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => {
          const width = Math.min(snap(layout.width * 0.5), 1000);
          onChange(
            setStage(layout, {
              shape,
              width,
              depth: shape === "arc" ? Math.round(width / 2) : 300,
              facing: side === "top" ? "down" : "up",
              label: { [locale]: t("stageLabel") },
            }),
          );
        }}
      >
        <PlusIcon />
        {t("addStage")}
      </Button>
      <p className="text-xs text-muted-foreground">{t("stageHint")}</p>
    </div>
  );
}
