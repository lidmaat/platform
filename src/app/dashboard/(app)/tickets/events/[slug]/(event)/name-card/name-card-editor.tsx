"use client";

import { ImageUpIcon, Trash2Icon, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { ConfirmDialog, useConfirm } from "@/components/dashboard/crud";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { MAX_UPLOAD_BYTES } from "@/core/files";
import {
  defaultNameCard,
  NAME_CARD_LIMITS,
  NAME_CARD_PER,
  NAME_CARD_PRESETS,
  NAME_STYLES,
  nameOnCard,
  type NameCardDesign,
  type NameCardField,
  type NameCardFieldKind,
  sheetLayout,
} from "@/core/name-cards";
import { apiRequest } from "@/lib/api-client";
import { useApiAction, useProblemText } from "@/lib/forms";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { cn } from "@/lib/utils";
import type { FileView } from "@/modules/files";
import { CardPreview, clamp, Panel, NumberField, FieldPanel } from "./card-parts";

// The name card editor (design doc 05 §7): the card on the left with the fields to drag, the settings on the right. What is
// shown is what gets printed: the same fractions, the same shrinking of long names, the background cut the same way.

const ACCEPT = "image/png,image/jpeg,image/webp";
const MAX_MB = MAX_UPLOAD_BYTES / 1024 / 1024;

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
