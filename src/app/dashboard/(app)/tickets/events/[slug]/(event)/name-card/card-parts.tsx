"use client";

import { useTranslations } from "next-intl";
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState, type ReactNode } from "react";
import {
  MM_TO_PT,
  placeText,
  type NameCardDesign,
  type NameCardField,
  type NameCardFieldKind,
  type NameCardFont,
  NAME_CARD_ALIGNS,
  NAME_CARD_FONTS,
  NAME_CARD_LIMITS,
} from "@/core/name-cards";
import { cn } from "@/lib/utils";
import type { FileView } from "@/modules/files";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";

const STEP = 0.005;
const BIG_STEP = 0.05;

const CSS_FONTS: Record<NameCardFont, string> = {
  sans: "Helvetica, Arial, sans-serif",
  serif: "'Times New Roman', Times, serif",
  mono: "'Courier New', Courier, monospace",
};

export const round = (n: number) => Math.round(n * 10_000) / 10_000;
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

type Drag = { kind: NameCardFieldKind; mode: "move" | "width"; startX: number; startY: number; from: NameCardField };

export function CardPreview({
  design,
  image,
  sample,
  selected,
  onSelect,
  onField,
}: {
  design: NameCardDesign;
  image: FileView | null;
  sample: Record<NameCardFieldKind, string>;
  selected: NameCardFieldKind;
  onSelect: (kind: NameCardFieldKind) => void;
  onField: (kind: NameCardFieldKind, patch: Partial<NameCardField>) => void;
}) {
  const t = useTranslations("nameCard");
  const card = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [widthPx, setWidthPx] = useState(0);

  useEffect(() => {
    const el = card.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidthPx(entry!.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Pixels on screen per point on paper.
  const scale = widthPx / (design.widthMm * MM_TO_PT);
  const placed = (field: NameCardField) => placeText(sample[field.kind], field, design);
  /** How much of the card's height a line of the field takes. */
  const lineHeight = (field: NameCardField) => field.size / (design.heightMm * MM_TO_PT);

  function place(field: NameCardField, x: number, y: number, width = field.width) {
    const w = clamp(width, 0.05, 1);
    onField(field.kind, { x: round(clamp(x, 0, 1 - w)), y: round(clamp(y, 0, 1 - lineHeight(field))), width: round(w) });
  }

  function start(e: PointerEvent<HTMLElement>, field: NameCardField, mode: Drag["mode"]) {
    e.preventDefault();
    e.stopPropagation();
    onSelect(field.kind);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { kind: field.kind, mode, startX: e.clientX, startY: e.clientY, from: field };
  }

  function move(e: PointerEvent<HTMLElement>) {
    const d = drag.current;
    const box = card.current?.getBoundingClientRect();
    if (!d || !box) return;
    const dx = (e.clientX - d.startX) / box.width;
    const dy = (e.clientY - d.startY) / box.height;
    if (d.mode === "move") place(d.from, d.from.x + dx, d.from.y + dy);
    else onField(d.kind, { width: round(clamp(d.from.width + dx, 0.05, 1 - d.from.x)) });
  }

  function key(e: KeyboardEvent<HTMLElement>, field: NameCardField) {
    const step = e.shiftKey ? BIG_STEP : STEP;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    place(field, field.x + m[0], field.y + m[1]);
  }

  return (
    <div
      ref={card}
      className="relative w-full touch-none overflow-hidden rounded-md border bg-white shadow-sm select-none"
      style={{
        aspectRatio: `${design.widthMm} / ${design.heightMm}`,
        maxWidth: `min(100%, calc(65vh * ${design.widthMm / design.heightMm}))`,
      }}
    >
      {image && (
        // Already resized WebP from /media; cut as the PDF cuts it (cover, from the middle).
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={image.url}
          alt={t("background.alt")}
          className="pointer-events-none absolute inset-0 size-full object-cover"
          draggable={false}
        />
      )}
      {widthPx > 0 &&
        design.fields
          .filter((f) => f.show)
          .map((field) => {
            const text = placed(field);
            return (
              <div
                key={field.kind}
                role="button"
                tabIndex={0}
                aria-label={t("field.box", { field: t(`field.${field.kind}`) })}
                aria-pressed={selected === field.kind}
                className={cn(
                  "absolute cursor-move outline-1 outline-offset-2 outline-white/70 outline-dashed",
                  selected === field.kind && "outline-2 outline-brand outline-solid",
                )}
                style={{ left: `${field.x * 100}%`, top: `${field.y * 100}%`, width: `${field.width * 100}%` }}
                onPointerDown={(e) => start(e, field, "move")}
                onPointerMove={move}
                onPointerUp={() => (drag.current = null)}
                onPointerCancel={() => (drag.current = null)}
                onFocus={() => onSelect(field.kind)}
                onKeyDown={(e) => key(e, field)}
              >
                <div
                  className="overflow-hidden whitespace-nowrap"
                  style={{
                    fontFamily: CSS_FONTS[field.font],
                    fontWeight: field.bold ? 700 : 400,
                    fontSize: text.fontSize * scale,
                    lineHeight: 1,
                    // A name made smaller stays on its line, as in the PDF.
                    marginTop: (text.top - field.y * design.heightMm * MM_TO_PT) * scale,
                    height: field.size * scale - (text.top - field.y * design.heightMm * MM_TO_PT) * scale,
                    color: field.color,
                    textAlign: field.align,
                  }}
                >
                  {sample[field.kind]}
                </div>
                <span
                  aria-hidden
                  className="absolute top-1/2 -right-2 h-4 w-2 -translate-y-1/2 cursor-ew-resize rounded-sm border border-brand bg-white"
                  onPointerDown={(e) => start(e, field, "width")}
                  onPointerMove={move}
                  onPointerUp={() => (drag.current = null)}
                  onPointerCancel={() => (drag.current = null)}
                />
              </div>
            );
          })}
    </div>
  );
}

export function Panel({ title, children, active }: { title: string; children: ReactNode; active?: boolean }) {
  return (
    <section className={cn("space-y-3 rounded-lg border p-4", active && "border-brand")}>
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** A number input that may be empty or half typed while editing; only a valid number reaches the design. */
export function NumberField({
  id,
  label,
  hint,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (n: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    // Changed from elsewhere (a preset, the image): show the new value.
    setShown(value);
    setText(String(value));
  }
  const parsed = Number(text.replace(",", "."));
  const valid = text.trim() !== "" && Number.isFinite(parsed) && parsed >= min && parsed <= max;
  return (
    <Field data-invalid={!valid || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        value={text}
        aria-invalid={!valid || undefined}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value.replace(",", "."));
          if (e.target.value.trim() !== "" && Number.isFinite(n) && n >= min && n <= max) {
            setShown(n);
            onChange(n);
          }
        }}
      />
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  );
}

export function FieldPanel({
  field,
  active,
  onFocus,
  onChange,
}: {
  field: NameCardField;
  active: boolean;
  onFocus: () => void;
  onChange: (patch: Partial<NameCardField>) => void;
}) {
  const t = useTranslations("nameCard.field");
  const id = (part: string) => `nc-${field.kind}-${part}`;
  return (
    <div onFocusCapture={onFocus} onPointerDown={onFocus}>
      <Panel title={t(field.kind)} active={active}>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4" checked={field.show} onChange={(e) => onChange({ show: e.target.checked })} />
          {t("show")}
        </label>
        {field.show && (
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor={id("font")}>{t("font")}</FieldLabel>
              <NativeSelect id={id("font")} value={field.font} onChange={(e) => onChange({ font: e.target.value as NameCardFont })}>
                {NAME_CARD_FONTS.map((f) => (
                  <option key={f} value={f}>
                    {t(`fonts.${f}`)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <NumberField
                id={id("size")}
                label={t("size")}
                value={field.size}
                min={NAME_CARD_LIMITS.minSize}
                max={NAME_CARD_LIMITS.maxSize}
                step={0.5}
                onChange={(size) => onChange({ size })}
              />
              <Field>
                <FieldLabel htmlFor={id("color")}>{t("color")}</FieldLabel>
                <input
                  id={id("color")}
                  type="color"
                  value={field.color}
                  onChange={(e) => onChange({ color: e.target.value.toLowerCase() })}
                  className="h-9 w-16 cursor-pointer rounded-md border border-input bg-background p-1"
                />
              </Field>
            </div>
            <NumberField
              id={id("width")}
              label={t("width")}
              value={Math.round(field.width * 100)}
              min={5}
              max={100}
              onChange={(percent) => onChange({ width: percent / 100, x: round(Math.min(field.x, 1 - percent / 100)) })}
            />
            <div className="grid grid-cols-2 items-end gap-3">
              <Field>
                <FieldLabel htmlFor={id("align")}>{t("align")}</FieldLabel>
                <NativeSelect
                  id={id("align")}
                  value={field.align}
                  onChange={(e) => onChange({ align: e.target.value as NameCardField["align"] })}
                >
                  {NAME_CARD_ALIGNS.map((a) => (
                    <option key={a} value={a}>
                      {t(`aligns.${a}`)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <label className="flex h-9 items-center gap-2 text-sm">
                <input type="checkbox" className="size-4" checked={field.bold} onChange={(e) => onChange({ bold: e.target.checked })} />
                {t("bold")}
              </label>
            </div>
            {field.kind === "seat" && <p className="text-xs text-muted-foreground">{t("noSeats")}</p>}
          </FieldGroup>
        )}
      </Panel>
    </div>
  );
}
