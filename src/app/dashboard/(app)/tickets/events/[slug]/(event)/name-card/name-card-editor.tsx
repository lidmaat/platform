"use client";

import { ImageUpIcon, Trash2Icon, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { ConfirmDialog, useConfirm } from "@/components/dashboard/crud";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { MAX_UPLOAD_BYTES } from "@/core/files";
import {
  defaultNameCard,
  MM_TO_PT,
  NAME_CARD_ALIGNS,
  NAME_CARD_FONTS,
  NAME_CARD_LIMITS,
  NAME_CARD_PER,
  NAME_CARD_PRESETS,
  NAME_STYLES,
  nameOnCard,
  placeText,
  type NameCardDesign,
  type NameCardField,
  type NameCardFieldKind,
  type NameCardFont,
  sheetLayout,
} from "@/core/name-cards";
import { apiRequest } from "@/lib/api-client";
import { useApiAction, useProblemText } from "@/lib/forms";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { cn } from "@/lib/utils";
import type { FileView } from "@/modules/files";

// The name card editor (design doc 05 §7): the card on the left with the fields to drag, the settings on the right. What is
// shown is what gets printed: the same fractions, the same shrinking of long names, the background cut the same way.

const ACCEPT = "image/png,image/jpeg,image/webp";
const MAX_MB = MAX_UPLOAD_BYTES / 1024 / 1024;
const STEP = 0.005;
const BIG_STEP = 0.05;

const CSS_FONTS: Record<NameCardFont, string> = {
  sans: "Helvetica, Arial, sans-serif",
  serif: "'Times New Roman', Times, serif",
  mono: "'Courier New', Courier, monospace",
};

const round = (n: number) => Math.round(n * 10_000) / 10_000;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** The same JSON whatever the key order (Postgres keeps jsonb keys in its own order). */
function stable(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v,
  );
}

type Props = { eventId: string; saved: NameCardDesign | null; background: FileView | null };

export function NameCardEditor({ eventId, saved, background }: Props) {
  const t = useTranslations("nameCard");
  const problemText = useProblemText();
  const [design, setDesign] = useState<NameCardDesign>(saved ?? defaultNameCard());
  const [image, setImage] = useState<FileView | null>(background);
  const [selected, setSelected] = useState<NameCardFieldKind>("name");
  const [notice, setNotice] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const { run, pending, error } = useApiAction();
  const remove = useConfirm(async () => {
    const result = await apiRequest("PUT", "/events/{id}/name-card", {
      params: { id: eventId },
      body: { design: null, backgroundFileId: null },
    });
    if (result.ok) {
      setDesign(defaultNameCard());
      setImage(null);
    }
    return result;
  });

  const changed =
    stable({ design, image: image?.id ?? null }) !== stable({ design: saved ?? defaultNameCard(), image: background?.id ?? null });
  useUnsavedGuard(changed);
  // The card it starts with can be saved as it is.
  const dirty = !saved || changed;
  const layout = sheetLayout(design);
  const perSheet = layout.columns * layout.rows;
  const preset = NAME_CARD_PRESETS.find((p) => p.widthMm === design.widthMm && p.heightMm === design.heightMm)?.key ?? "custom";

  const change = (patch: Partial<NameCardDesign>) => setDesign((d) => ({ ...d, ...patch }));
  const changeField = (kind: NameCardFieldKind, patch: Partial<NameCardField>) =>
    setDesign((d) => ({ ...d, fields: d.fields.map((f) => (f.kind === kind ? { ...f, ...patch } : f)) }));

  /** A new card size; the fields keep their place on the card (they are fractions). */
  function resize(widthMm: number, heightMm: number) {
    change({ widthMm, heightMm });
    setNotice(null);
  }

  /** The card's height from the image's proportions (or its width, when the height would not fit on A4). */
  function followImage(img: Pick<FileView, "width" | "height">, widthMm = design.widthMm) {
    const ratio = img.width / img.height;
    let w = widthMm;
    let h = Math.round((w / ratio) * 10) / 10;
    if (h > NAME_CARD_LIMITS.maxHeightMm || h < NAME_CARD_LIMITS.minMm) {
      h = clamp(h, NAME_CARD_LIMITS.minMm, NAME_CARD_LIMITS.maxHeightMm);
      w = clamp(Math.round(h * ratio * 10) / 10, NAME_CARD_LIMITS.minMm, NAME_CARD_LIMITS.maxWidthMm);
    }
    change({ widthMm: w, heightMm: h });
  }

  const ratioDiffers = (img: Pick<FileView, "width" | "height">) =>
    Math.abs(img.width / img.height / (design.widthMm / design.heightMm) - 1) > 0.02;

  async function upload(chosen: File) {
    setUploadError(null);
    setNotice(null);
    if (chosen.size > MAX_UPLOAD_BYTES) {
      setUploadError(t("background.tooLarge", { mb: MAX_MB }));
      return;
    }
    setUploading(true);
    const form = new FormData();
    form.append("purpose", "image");
    form.append("file", chosen);
    const uploaded = await apiRequest("POST", "/files", { body: form });
    setUploading(false);
    if (!uploaded.ok) {
      const { code } = uploaded.problem;
      setUploadError(
        code === "unsupported_file_type"
          ? t("background.unsupported")
          : code === "payload_too_large"
            ? t("background.tooLarge", { mb: MAX_MB })
            : problemText(uploaded.problem),
      );
      return;
    }
    setImage(uploaded.data);
    if (ratioDiffers(uploaded.data)) {
      followImage(uploaded.data);
      setNotice(t("background.resized"));
    }
  }

  function save() {
    void run(() =>
      apiRequest("PUT", "/events/{id}/name-card", { params: { id: eventId }, body: { design, backgroundFileId: image?.id ?? null } }),
    );
  }

  const sample = {
    name: nameOnCard(design.nameStyle, t("sample.first"), t("sample.last")),
    seat: design.per === "order" ? t("sample.seats") : t("sample.seat"),
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <p className="max-w-2xl text-sm text-muted-foreground">{t("intro")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {dirty ? t("unsaved") : t("saved")}
          </span>
          {saved && (
            <Button type="button" variant="ghost" disabled={pending} onClick={() => remove.ask(true)}>
              <Trash2Icon />
              {t("remove")}
            </Button>
          )}
          <Button type="button" disabled={pending || !dirty || perSheet === 0} onClick={save}>
            {t("save")}
          </Button>
        </div>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-3">
          <CardPreview design={design} image={image} sample={sample} selected={selected} onSelect={setSelected} onField={changeField} />
          <p className="text-sm text-muted-foreground">{t("dragHint")}</p>
          <p className={cn("text-sm", perSheet === 0 ? "text-destructive" : "text-muted-foreground")}>
            {perSheet === 0 ? t("tooLarge") : t(layout.landscape ? "perSheet.landscape" : "perSheet.portrait", { count: perSheet })}
          </p>
        </div>

        <div className="space-y-6">
          <Panel title={t("background.title")}>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={uploading} onClick={() => input.current?.click()}>
                <ImageUpIcon />
                {uploading ? t("background.uploading") : image ? t("background.replace") : t("background.choose")}
              </Button>
              {image && (
                <Button type="button" variant="ghost" onClick={() => setImage(null)}>
                  <XIcon />
                  {t("background.remove")}
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">{t("background.formats", { mb: MAX_MB })}</p>
            <input
              ref={input}
              type="file"
              accept={ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void upload(file);
              }}
            />
            {uploadError && (
              <Alert variant="destructive">
                <AlertDescription>{uploadError}</AlertDescription>
              </Alert>
            )}
            <p role="status" className="text-sm text-muted-foreground empty:hidden">
              {notice}
            </p>
          </Panel>

          <Panel title={t("card.title")}>
            <FieldGroup className="gap-4">
              <Field>
                <FieldLabel htmlFor="nc-size">{t("card.size")}</FieldLabel>
                <NativeSelect
                  id="nc-size"
                  value={preset}
                  onChange={(e) => {
                    const p = NAME_CARD_PRESETS.find((x) => x.key === e.target.value);
                    if (p) resize(p.widthMm, p.heightMm);
                  }}
                >
                  {NAME_CARD_PRESETS.map((p) => (
                    <option key={p.key} value={p.key}>
                      {t(`card.presets.${p.key}`)}
                    </option>
                  ))}
                  <option value="custom" disabled={preset !== "custom"}>
                    {t("card.presets.custom")}
                  </option>
                </NativeSelect>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <NumberField
                  id="nc-width"
                  label={t("card.width")}
                  value={design.widthMm}
                  min={NAME_CARD_LIMITS.minMm}
                  max={NAME_CARD_LIMITS.maxWidthMm}
                  onChange={(n) => resize(n, design.heightMm)}
                />
                <NumberField
                  id="nc-height"
                  label={t("card.height")}
                  value={design.heightMm}
                  min={NAME_CARD_LIMITS.minMm}
                  max={NAME_CARD_LIMITS.maxHeightMm}
                  onChange={(n) => resize(design.widthMm, n)}
                />
              </div>
              {image && ratioDiffers(image) && (
                <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => followImage(image)}>
                  {t("card.fitImage")}
                </Button>
              )}
              <Field>
                <FieldLabel htmlFor="nc-per">{t("card.per")}</FieldLabel>
                <NativeSelect id="nc-per" value={design.per} onChange={(e) => change({ per: e.target.value as NameCardDesign["per"] })}>
                  {NAME_CARD_PER.map((p) => (
                    <option key={p} value={p}>
                      {t(`card.perOptions.${p}`)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="nc-name-style">{t("card.nameStyle")}</FieldLabel>
                <NativeSelect
                  id="nc-name-style"
                  value={design.nameStyle}
                  onChange={(e) => change({ nameStyle: e.target.value as NameCardDesign["nameStyle"] })}
                >
                  {NAME_STYLES.map((s) => (
                    <option key={s} value={s}>
                      {t(`card.nameStyles.${s}`)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <NumberField
                id="nc-gap"
                label={t("card.gap")}
                hint={t("card.gapHint")}
                value={design.gapMm}
                min={0}
                max={NAME_CARD_LIMITS.maxGapMm}
                onChange={(n) => change({ gapMm: n })}
              />
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={design.cutMarks}
                  onChange={(e) => change({ cutMarks: e.target.checked })}
                />
                {t("card.cutMarks")}
              </label>
            </FieldGroup>
          </Panel>

          {design.fields.map((field) => (
            <FieldPanel
              key={field.kind}
              field={field}
              active={selected === field.kind}
              onFocus={() => setSelected(field.kind)}
              onChange={(patch) => changeField(field.kind, patch)}
            />
          ))}
        </div>
      </div>

      <ConfirmDialog {...remove.props} title={t("remove")} description={t("removeConfirm")} confirmLabel={t("remove")} />
    </div>
  );
}

function Panel({ title, children, active }: { title: string; children: ReactNode; active?: boolean }) {
  return (
    <section className={cn("space-y-3 rounded-lg border p-4", active && "border-brand")}>
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** A number input that may be empty or half typed while editing; only a valid number reaches the design. */
function NumberField({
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

function FieldPanel({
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

type Drag = { kind: NameCardFieldKind; mode: "move" | "width"; startX: number; startY: number; from: NameCardField };

function CardPreview({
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
