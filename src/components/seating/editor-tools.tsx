"use client";

import {
  ArmchairIcon,
  CircleIcon,
  type LucideIcon,
  MousePointer2Icon,
  PaintbrushIcon,
  RectangleHorizontalIcon,
  Rows3Icon,
  RulerIcon,
  SquareIcon,
  WavesIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type LocalizedText } from "@/core/text";
import { addRowBlock, nextRowLabel, nextTableLabel, rowDefaults } from "@/seating/edit";
import { emptySlots } from "@/seating/modify";
import { DEFAULT_AISLE, type Layout, type Numbering, type RowGeometry, SEAT_TAGS, seatsPerZone, type SeatTag } from "@/seating/layout";
import { cn } from "@/lib/utils";
import { CheckField, Field, useMetres, NumberField, NumberingField, SelectField, SliderField } from "./editor-fields";

// ── The tools ───────────────────────────────────────────────────────────────────────────────

// The editor's tools (layout A of the prototype): what the top bar offers and
// what the side panel shows while a tool is chosen. Placing tools (row, table, shape) act
// on a click in the plan; the block tool places from its panel.

export type Tool = "select" | "seats" | "row" | "block" | "table" | "shape" | "paint" | "measure";

export const TOOL_GROUPS: { tool: Tool; key: string; icon: LucideIcon }[][] = [
  [
    { tool: "select", key: "V", icon: MousePointer2Icon },
    { tool: "seats", key: "S", icon: ArmchairIcon },
  ],
  [
    { tool: "row", key: "R", icon: Rows3Icon },
    { tool: "block", key: "B", icon: WavesIcon },
    { tool: "table", key: "T", icon: CircleIcon },
    { tool: "shape", key: "O", icon: SquareIcon },
  ],
  [
    { tool: "paint", key: "K", icon: PaintbrushIcon },
    { tool: "measure", key: "M", icon: RulerIcon },
  ],
];

/** The letter that chooses each tool while the canvas has focus. */
export const TOOL_KEYS = new Map(TOOL_GROUPS.flat().map((x) => [x.key.toLowerCase(), x.tool]));

/** Tools that select single seats rather than whole items. */
export const seatTools: ReadonlySet<Tool> = new Set(["seats", "paint"]);

type RowToolSettings = { count: number; numbering: Numbering; curve: RowGeometry["curve"]; aisle: boolean; seatWidth: number };
export type BlockToolSettings = RowToolSettings & { rows: number; pitch: number };
export type TableToolSettings = { type: "round" | "rect"; seats: number };
type ShapeToolSettings = { label: string };
export type Brush = { kind: "zone"; zone: string } | { kind: "tag"; tag: SeatTag } | { kind: "remove" };
export type Measure = { from: { x: number; y: number }; to: { x: number; y: number } };

export type ToolSettings = {
  row: RowToolSettings;
  block: BlockToolSettings;
  table: TableToolSettings;
  shape: ShapeToolSettings;
  brush: Brush;
};

export function initialToolSettings(layout: Layout): ToolSettings {
  const d = rowDefaults(layout);
  const row: RowToolSettings = {
    count: 14,
    numbering: "odd-left",
    curve: layout.stage ? "stage" : "straight",
    aisle: true,
    seatWidth: d.seatWidth,
  };
  return {
    row,
    block: { ...row, rows: 6, pitch: d.rowPitch },
    table: { type: "round", seats: 8 },
    shape: { label: "" },
    brush: { kind: "zone", zone: layout.zones[0]?.key ?? "" },
  };
}

const sameBrush = (a: Brush, b: Brush) => JSON.stringify(a) === JSON.stringify(b);

type PanelProps = {
  tool: Tool;
  layout: Layout;
  settings: ToolSettings;
  onSettings: (next: ToolSettings) => void;
  measure: Measure | null;
  text: (value: LocalizedText) => string;
  /** The block tool places from its panel. */
  onAdd: (next: { layout: Layout; keys: string[] }) => void;
  onManageZones: () => void;
};

function Head({ icon: Icon, title, text }: { icon: LucideIcon; title: string; text: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-brand-tint text-brand-dark [&_svg]:size-4">
        <Icon />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="font-semibold">{title}</h2>
        <p className="text-xs text-muted-foreground">{text}</p>
      </div>
    </div>
  );
}

/** The side panel of a tool that adds, paints or measures; null for select and seats. */
export function ToolPanel(props: PanelProps) {
  const metres = useMetres();
  const t = useTranslations("seatingEditor.tools");
  const add = useTranslations("seatingEditor.add");
  const tags = useTranslations("seatingEditor.seats.tagNames");
  const { tool, layout, settings, onSettings } = props;
  const icon = TOOL_GROUPS.flat().find((x) => x.tool === tool)!.icon;

  if (tool === "row" || tool === "block") {
    const s = tool === "row" ? settings.row : settings.block;
    const set = (patch: Partial<BlockToolSettings>) =>
      onSettings(
        tool === "row" ? { ...settings, row: { ...settings.row, ...patch } } : { ...settings, block: { ...settings.block, ...patch } },
      );
    const width = s.count * s.seatWidth + (s.aisle && s.count > 1 ? DEFAULT_AISLE : 0);
    const curve = layout.stage ? s.curve : "straight";
    return (
      <div className="space-y-4">
        <Head icon={icon} title={t(`${tool}.title`)} text={t(`${tool}.text`)} />
        <div className="grid grid-cols-2 gap-2">
          {tool === "block" && (
            <NumberField
              apply="clamp"
              id="tool-rows"
              label={add("rows")}
              min={1}
              max={50}
              value={settings.block.rows}
              onApply={(rows) => set({ rows })}
            />
          )}
          <NumberField
            apply="clamp"
            id="tool-count"
            label={tool === "block" ? add("seatsPerRow") : add("seats")}
            min={1}
            max={200}
            value={s.count}
            onApply={(count) => set({ count })}
          />
        </div>
        <SliderField
          id="tool-seat-width"
          label={add("seatWidth")}
          value={s.seatWidth}
          min={40}
          max={80}
          unit="cm"
          onChange={(seatWidth) => set({ seatWidth })}
        />
        {tool === "block" && (
          <SliderField
            id="tool-pitch"
            label={add("pitch")}
            value={settings.block.pitch}
            min={70}
            max={130}
            step={2}
            unit="cm"
            onChange={(pitch) => set({ pitch })}
          />
        )}
        <div className="space-y-1">
          <SelectField
            id="tool-curve"
            label={add("curve")}
            value={curve}
            disabled={!layout.stage}
            options={[
              { value: "stage", label: add("curveStage") },
              { value: "straight", label: add("curveStraight") },
            ]}
            onChange={(next) => set({ curve: next })}
          />
          {!layout.stage && <p className="text-xs text-muted-foreground">{add("curveNeedsStage")}</p>}
        </div>
        <NumberingField id="tool-numbering" label={add("numbering")} value={s.numbering} onChange={(numbering) => set({ numbering })} />
        <CheckField label={add("middleAisle")} checked={s.aisle} onChange={(aisle) => set({ aisle })} />
        {tool === "row" ? (
          <p className="rounded-md bg-muted p-2 text-sm">{t("row.click", { label: nextRowLabel(layout), width: metres(width) })}</p>
        ) : (
          <>
            <Button
              type="button"
              className="w-full"
              onClick={() =>
                props.onAdd(
                  addRowBlock(layout, {
                    rows: settings.block.rows,
                    count: s.count,
                    pitch: settings.block.pitch,
                    seatWidth: s.seatWidth,
                    curve,
                    middleAisle: s.aisle,
                    numbering: s.numbering,
                  }),
                )
              }
            >
              {add("submitBlock", { count: settings.block.rows })}
            </Button>
            <p className="text-xs text-muted-foreground">
              {add("blockHint", { count: settings.block.rows * s.count })} {add("blockWhere")}
            </p>
          </>
        )}
      </div>
    );
  }

  if (tool === "table") {
    const set = (patch: Partial<TableToolSettings>) => onSettings({ ...settings, table: { ...settings.table, ...patch } });
    return (
      <div className="space-y-4">
        <Head icon={icon} title={t("table.title")} text={t("table.text")} />
        <SelectField
          id="tool-table-type"
          label={add("tableType")}
          value={settings.table.type}
          options={[
            { value: "round", label: add("round") },
            { value: "rect", label: add("rect") },
          ]}
          onChange={(type) => set({ type })}
        />
        <NumberField
          apply="clamp"
          id="tool-table-seats"
          label={add("seats")}
          min={1}
          max={40}
          value={settings.table.seats}
          onApply={(seats) => set({ seats })}
        />
        <p className="rounded-md bg-muted p-2 text-sm">{t("table.click", { label: nextTableLabel(layout) })}</p>
      </div>
    );
  }

  if (tool === "shape") {
    return (
      <div className="space-y-4">
        <Head icon={icon} title={t("shape.title")} text={t("shape.text")} />
        <Field id="tool-shape-label" label={add("shapeLabel")}>
          <Input
            id="tool-shape-label"
            value={settings.shape.label}
            maxLength={40}
            placeholder={add("shapePlaceholder")}
            onChange={(e) => onSettings({ ...settings, shape: { label: e.target.value } })}
          />
        </Field>
        <p className="rounded-md bg-muted p-2 text-sm">{t("shape.click")}</p>
      </div>
    );
  }

  if (tool === "paint") {
    const counts = seatsPerZone(layout);
    const tagCount = (tag: SeatTag) =>
      layout.sections.reduce((n, s) => n + s.groups.reduce((m, g) => m + g.seats.filter((seat) => seat.tags?.includes(tag)).length, 0), 0);
    const brush = (b: Brush, swatch: React.ReactNode, label: string, count?: number) => {
      const on = sameBrush(b, settings.brush);
      return (
        <Button
          key={JSON.stringify(b)}
          type="button"
          variant="outline"
          aria-pressed={on}
          className={cn("h-auto w-full justify-start gap-2 py-2", on && "border-2 border-brand-dark font-semibold")}
          onClick={() => onSettings({ ...settings, brush: b })}
        >
          {swatch}
          <span className="flex-1 text-left">{label}</span>
          {count !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{count}</span>}
        </Button>
      );
    };
    return (
      <div className="space-y-4">
        <Head icon={icon} title={t("paint.title")} text={t("paint.text")} />
        <div className="space-y-2">
          <div className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("paint.zones")}</div>
          {layout.zones.length === 0 && <p className="text-sm text-muted-foreground">{t("paint.noZones")}</p>}
          {layout.zones.map((z) =>
            brush(
              { kind: "zone", zone: z.key },
              <span className="size-3.5 shrink-0 rounded-full" style={{ background: z.color }} />,
              props.text(z.name) || z.key,
              counts.get(z.key) ?? 0,
            ),
          )}
          <Button type="button" size="sm" variant="link" className="h-auto p-0" onClick={props.onManageZones}>
            {t("paint.manageZones")}
          </Button>
        </div>
        <div className="space-y-2">
          <div className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("paint.tags")}</div>
          {SEAT_TAGS.map((tag) => brush({ kind: "tag", tag }, <TagSwatch tag={tag} />, tags(tag), tagCount(tag)))}
          {brush(
            { kind: "remove" },
            <span className="size-3.5 shrink-0 rounded-full border-2 border-dashed border-muted-foreground" />,
            t("paint.remove"),
            emptySlots(layout).length,
          )}
        </div>
        <p className="text-xs text-muted-foreground">{t("paint.hint")}</p>
      </div>
    );
  }

  if (tool === "measure") {
    const m = props.measure;
    return (
      <div className="space-y-4">
        <Head icon={icon} title={t("measure.title")} text={t("measure.text")} />
        {m ? (
          <p className="font-heading text-2xl font-semibold tabular-nums">
            {metres(Math.round(Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y)))}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{t("measure.none")}</p>
        )}
      </div>
    );
  }
  return null;
}

function TagSwatch({ tag }: { tag: SeatTag }) {
  if (tag === "wheelchair") return <RectangleHorizontalIcon className="size-3.5 shrink-0 fill-muted-foreground text-muted-foreground" />;
  return (
    <span className={cn("size-3.5 shrink-0 rounded-full border-2 border-muted-foreground", tag === "restricted_view" && "border-dashed")} />
  );
}
