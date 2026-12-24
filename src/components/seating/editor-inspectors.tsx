"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type Locale } from "@/core/locale";
import {
  curveRow,
  middleAisle,
  relabelGroup,
  renumberRow,
  renumberTable,
  rowCurve,
  rowNumbering,
  setSeatTag,
  setSeatZone,
  updateRowGeometry,
  updateShape,
  updateStage,
} from "@/seating/modify";
import {
  allSeats,
  type Group,
  type Layout,
  type Numbering,
  type Row,
  type RowGeometry,
  SEAT_TAGS,
  type Shape,
  type Stage,
} from "@/seating/layout";
import {
  CheckField,
  Field,
  int,
  useMetres,
  NumberField,
  NumberingField,
  type OnChange,
  SelectField,
  SliderField,
  type Text,
} from "./editor-fields";

function RowGeometryForm({ layout, row, onChange }: { layout: Layout; row: Row & { geometry: RowGeometry }; onChange: OnChange }) {
  const metres = useMetres();
  const t = useTranslations("seatingEditor.inspect");
  const g = row.geometry;
  const set = (patch: Parameters<typeof updateRowGeometry>[2], field: string) =>
    onChange(updateRowGeometry(layout, row.key, patch), `row:${row.key}:${field}`);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <NumberField
          apply="live"
          id="row-count"
          label={t("seats")}
          value={g.count}
          min={1}
          max={200}
          onApply={(count) => set({ count, ...(g.aisle ? { aisle: middleAisle(count) } : {}) }, "count")}
        />
        <NumberField
          apply="live"
          id="row-first"
          label={t("firstNumber")}
          value={g.firstNumber}
          min={0}
          max={9999}
          onApply={(firstNumber) => set({ firstNumber }, "first")}
        />
      </div>
      <NumberingField
        id="row-numbering"
        label={t("numbering")}
        value={g.numbering}
        onChange={(numbering) => set({ numbering }, "numbering")}
      />
      <SliderField
        id="row-seat-width"
        label={t("seatWidth")}
        value={g.seatWidth}
        min={40}
        max={80}
        unit="cm"
        onChange={(seatWidth) => set({ seatWidth }, "seatWidth")}
      />
      <SelectField
        id="row-curve"
        label={t("curve")}
        value={g.curve}
        disabled={!layout.stage && g.curve === "straight"}
        options={[
          { value: "stage", label: t("curveStage") },
          { value: "straight", label: t("curveStraight") },
        ]}
        onChange={(curve) => set({ curve }, "curve")}
      />
      <CheckField
        label={t("middleAisle")}
        checked={!!g.aisle}
        onChange={(on) => set({ aisle: on ? middleAisle(g.count) : null }, "aisle")}
      />
      {g.aisle && (
        <SliderField
          id="row-aisle"
          label={t("aisleWidth")}
          value={g.aisle.width}
          min={60}
          max={300}
          step={10}
          unit="cm"
          onChange={(width) => set({ aisle: { ...g.aisle!, width } }, "aisleWidth")}
        />
      )}
      <p className="text-xs text-muted-foreground">{t("rowSize", { width: metres(rowSpan(g)) })}</p>
    </div>
  );
}

const rowSpan = (g: RowGeometry) => g.count * g.seatWidth + (g.aisle ? g.aisle.width : 0);

/** Label, numbering and (rows) curve of one row or table. Remount with key={group.key}. */
export function GroupInspector({ layout, group, onChange }: { layout: Layout; group: Group; onChange: OnChange }) {
  const t = useTranslations("seatingEditor.inspect");
  const isRow = group.kind === "row";
  const detected = isRow ? rowNumbering(group) : null;
  const [label, setLabel] = useState(group.label);
  const [numbering, setNumbering] = useState<Numbering>(detected?.numbering ?? "left-to-right");
  const [first, setFirst] = useState(String(detected?.first ?? 1));
  const curve = isRow ? rowCurve(group) : 0;
  const geometryRow = isRow && group.geometry ? (group as Row & { geometry: RowGeometry }) : null;

  return (
    <div className="space-y-3">
      <form
        className="space-y-1"
        onSubmit={(e) => {
          e.preventDefault();
          onChange(relabelGroup(layout, group.key, label));
        }}
      >
        <Field id="inspect-label" label={isRow ? t("rowLabel") : t("tableLabel")}>
          <div className="flex gap-2">
            <Input id="inspect-label" value={label} maxLength={isRow ? 20 : 16} onChange={(e) => setLabel(e.target.value)} />
            <Button type="submit" size="sm" variant="outline" disabled={!label.trim() || label.trim() === group.label}>
              {t("apply")}
            </Button>
          </div>
        </Field>
        {!isRow && <p className="text-xs text-muted-foreground">{t("tableLabelHint")}</p>}
      </form>

      {geometryRow && <RowGeometryForm layout={layout} row={geometryRow} onChange={onChange} />}

      {!geometryRow && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            const from = Math.max(0, int(first, 1));
            onChange(isRow ? renumberRow(layout, group.key, numbering, from) : renumberTable(layout, group.key, from));
          }}
        >
          {isRow && <NumberingField id="inspect-numbering" label={t("numbering")} value={numbering} onChange={setNumbering} />}
          <Field id="inspect-first" label={t("firstNumber")}>
            <div className="flex gap-2">
              <Input id="inspect-first" type="number" min={0} max={9999} value={first} onChange={(e) => setFirst(e.target.value)} />
              <Button type="submit" size="sm" variant="outline">
                {t("renumber")}
              </Button>
            </div>
          </Field>
          {isRow && !detected && <p className="text-xs text-muted-foreground">{t("customNumbers")}</p>}
        </form>
      )}

      {isRow && !geometryRow && group.seats.length >= 3 && (
        <SliderField
          id="inspect-curve"
          label={t("curve")}
          value={curve}
          min={-200}
          max={200}
          step={10}
          hint={t("curveHint")}
          onChange={(v) => onChange(curveRow(layout, group.key, v), `curve:${group.key}`)}
        />
      )}
    </div>
  );
}

/** Text, kind and size of one shape. Remount with key={shape.key}. */
export function ShapeInspector({ layout, shape, locale, onChange }: { layout: Layout; shape: Shape; locale: Locale; onChange: OnChange }) {
  const t = useTranslations("seatingEditor.inspect");
  const add = useTranslations("seatingEditor.add");
  const [label, setLabel] = useState(shape.label?.[locale] ?? Object.values(shape.label ?? {}).find(Boolean) ?? "");
  const [role, setRole] = useState(shape.role);
  const [type, setType] = useState(shape.type);
  const [width, setWidth] = useState(String(shape.width));
  const [height, setHeight] = useState(String(shape.height));
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const text = label.trim();
        onChange(
          updateShape(layout, shape.key, {
            role,
            type,
            width: int(width, shape.width),
            height: int(height, shape.height),
            label: text ? { ...shape.label, [locale]: text } : null,
          }),
        );
      }}
    >
      <Field id="shape-label" label={add("shapeLabel")}>
        <Input id="shape-label" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <SelectField
          id="shape-role"
          label={add("shapeRole")}
          value={role}
          options={[
            { value: "stage", label: add("stage") },
            { value: "other", label: t("otherShort") },
          ]}
          onChange={setRole}
        />
        <SelectField
          id="shape-type"
          label={t("shapeType")}
          value={type}
          options={[
            { value: "rect", label: t("rect") },
            { value: "ellipse", label: t("ellipse") },
          ]}
          onChange={setType}
        />
        <NumberField
          apply="text"
          id="shape-width"
          label={t("width")}
          min={10}
          max={layout.width}
          step={10}
          value={width}
          onChange={setWidth}
        />
        <NumberField
          apply="text"
          id="shape-height"
          label={t("height")}
          min={10}
          max={layout.height}
          step={10}
          value={height}
          onChange={setHeight}
        />
      </div>
      <Button type="submit" size="sm" variant="outline" className="w-full">
        {t("apply")}
      </Button>
    </form>
  );
}

/** Zone and tags of the chosen seats (all seats of the selected items, or single seats). */
export function SeatProperties({
  layout,
  seatKeys,
  text,
  onChange,
}: {
  layout: Layout;
  seatKeys: ReadonlySet<string>;
  text: Text;
  onChange: OnChange;
}) {
  const t = useTranslations("seatingEditor.seats");
  const tags = useTranslations("seatingEditor.seats.tagNames");
  const seats = allSeats(layout).filter((s) => seatKeys.has(s.key));
  if (seats.length === 0) return null;
  const zonesUsed = new Set(seats.map((s) => s.zone ?? ""));
  const zone = zonesUsed.size === 1 ? [...zonesUsed][0]! : "*";
  return (
    <div className="space-y-3">
      <SelectField
        id="seats-zone"
        label={t("zone")}
        value={zone}
        options={[
          ...(zone === "*" ? [{ value: "*", label: t("mixed"), disabled: true }] : []),
          { value: "", label: t("noZone") },
          ...layout.zones.map((z) => ({ value: z.key, label: text(z.name) || z.key })),
        ]}
        onChange={(value) => onChange(setSeatZone(layout, seatKeys, value || null))}
      />
      <fieldset className="space-y-1">
        <legend className="mb-1 text-sm font-medium">{t("tags")}</legend>
        {SEAT_TAGS.map((tag) => {
          const count = seats.filter((s) => s.tags?.includes(tag)).length;
          return (
            <CheckField
              key={tag}
              label={tags(tag)}
              checked={count === seats.length}
              mixed={count > 0 && count < seats.length}
              onChange={(on) => onChange(setSeatTag(layout, seatKeys, tag, on))}
            />
          );
        })}
      </fieldset>
    </div>
  );
}

export function StageShapeField({ id, value, onChange }: { id: string; value: Stage["shape"]; onChange: (v: Stage["shape"]) => void }) {
  const t = useTranslations("seatingEditor.stage");
  return (
    <SelectField
      id={id}
      label={t("shape")}
      value={value}
      options={[
        { value: "arc", label: t("shapes.arc") },
        { value: "rounded", label: t("shapes.rounded") },
        { value: "rect", label: t("shapes.rect") },
      ]}
      onChange={onChange}
    />
  );
}

/** The stage: shape, width, depth, rounding, which side the audience is on. Live. */
export function StageInspector({ layout, onChange }: { layout: Layout; onChange: OnChange }) {
  const t = useTranslations("seatingEditor.stage");
  const stage = layout.stage;
  if (!stage) return null;
  const set = (patch: Partial<Stage>, field: string) => onChange(updateStage(layout, patch), `stage:${field}`);
  return (
    <div className="space-y-3">
      <StageShapeField id="stage-shape" value={stage.shape} onChange={(shape) => set({ shape }, "shape")} />
      <SliderField
        id="stage-width"
        label={t("width")}
        value={stage.width}
        min={100}
        max={Math.min(layout.width, 3000)}
        step={10}
        unit="cm"
        onChange={(width) => set({ width }, "width")}
      />
      <SliderField
        id="stage-depth"
        label={t("depth")}
        value={stage.depth}
        min={50}
        max={Math.min(layout.height / 2, 1500)}
        step={10}
        unit="cm"
        onChange={(depth) => set({ depth }, "depth")}
      />
      {stage.shape === "rounded" && (
        <SliderField
          id="stage-radius"
          label={t("radius")}
          value={stage.radius ?? 100}
          min={10}
          max={Math.min(stage.width / 2, stage.depth)}
          step={10}
          unit="cm"
          onChange={(radius) => set({ radius }, "radius")}
        />
      )}
      <SelectField
        id="stage-facing"
        label={t("facing")}
        value={stage.facing}
        options={[
          { value: "down", label: t("facingDown") },
          { value: "up", label: t("facingUp") },
        ]}
        onChange={(facing) => set({ facing, y: facing === "down" ? 0 : layout.height }, "facing")}
      />
      <p className="text-pretty text-xs text-muted-foreground">{t("hint")}</p>
    </div>
  );
}
