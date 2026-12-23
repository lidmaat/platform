"use client";

import { useTranslations } from "next-intl";
import { errorId, invalidProps, submitHandler } from "@/lib/forms";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { useState } from "react";
import { MAX_URL_LENGTH } from "@/core/constants";
import { SaveBar, Section } from "@/components/dashboard/page-parts";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MAX_UPLOAD_BYTES } from "@/core/files";
import { brandPalette, DEFAULT_BRAND_COLOR, HEX_COLOR } from "@/core/organization";
import { type OrganizationSettingsView } from "@/modules/organization";
import { ImageField } from "./image-field";
import { useSaveSettings } from "./use-save-settings";

export function BrandingForm({ settings }: { settings: OrganizationSettingsView }) {
  const t = useTranslations("settings.branding");
  const { save, pending, status, errorFor } = useSaveSettings();
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty || pending);
  const [color, setColor] = useState(settings.brandColor ?? "");
  const value = color.trim();
  const valid = HEX_COLOR.test(value);
  const colorError = value && !valid ? t("colorInvalid") : errorFor("brandColor");
  const preview = valid ? value : DEFAULT_BRAND_COLOR;
  // What public pages will use: a color too light for white text comes out darker.
  const shown = brandPalette(preview).brand;
  const mb = MAX_UPLOAD_BYTES / 1024 / 1024;

  function onSubmit(form: FormData) {
    if (value && !valid) return;
    // Cleared before sending: what is typed while the answer is on its way is unsaved again.
    setDirty(false);
    void save({
      brandColor: value || null,
      websiteUrl: String(form.get("websiteUrl") ?? "").trim() || null,
      termsUrl: String(form.get("termsUrl") ?? "").trim() || null,
      privacyUrl: String(form.get("privacyUrl") ?? "").trim() || null,
    }).then((ok) => !ok && setDirty(true));
  }

  return (
    <Section title={t("title")} description={t("description")}>
      <FieldGroup>
        <ImageField
          field="logoFileId"
          purpose="logo"
          current={settings.logo}
          label={t("logo")}
          hint={t("logoHint", { mb })}
          alt={t("logoAlt", { name: settings.name })}
          shape="wide"
          alsoAsIcon={!settings.icon}
        />
        <ImageField
          field="iconFileId"
          purpose="icon"
          current={settings.icon}
          label={t("icon")}
          hint={t("iconHint")}
          alt={t("iconAlt")}
          shape="square"
        />
        <ImageField
          field="iconDarkFileId"
          purpose="icon"
          current={settings.iconDark}
          label={t("iconDark")}
          hint={t("iconDarkHint")}
          alt={t("iconDarkAlt")}
          shape="square"
          dark
        />
      </FieldGroup>
      <form onSubmit={submitHandler(onSubmit)} onInput={() => setDirty(true)}>
        <FieldGroup>
          <Field data-invalid={!!colorError || undefined}>
            <FieldLabel htmlFor="brandColor">{t("color")}</FieldLabel>
            <div className="flex items-center gap-3">
              <input
                type="color"
                aria-label={t("colorPicker")}
                value={preview}
                onChange={(e) => setColor(e.target.value)}
                className="h-9 w-12 cursor-pointer rounded-md border border-input bg-background p-1"
              />
              <Input
                id="brandColor"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                placeholder={DEFAULT_BRAND_COLOR}
                className="w-32 font-mono"
                maxLength={7}
                {...invalidProps("brandColor", colorError)}
              />
              <span
                className="inline-flex h-9 items-center rounded-md px-4 text-sm font-medium text-white"
                style={{ backgroundColor: shown }}
              >
                {t("preview")}
              </span>
            </div>
            {colorError ? (
              <FieldError id={errorId("brandColor")}>{colorError}</FieldError>
            ) : valid && shown !== value.toLowerCase() ? (
              <FieldDescription className="text-warning">{t("lowContrast")}</FieldDescription>
            ) : (
              <FieldDescription>{t("colorHint")}</FieldDescription>
            )}
          </Field>
          <Field data-invalid={!!errorFor("websiteUrl") || undefined}>
            <FieldLabel htmlFor="websiteUrl">{t("website")}</FieldLabel>
            <Input
              id="websiteUrl"
              maxLength={MAX_URL_LENGTH}
              name="websiteUrl"
              type="url"
              defaultValue={settings.websiteUrl ?? ""}
              placeholder="https://www.example.be"
              {...invalidProps("websiteUrl", errorFor("websiteUrl"))}
            />
            <FieldError id={errorId("websiteUrl")}>{errorFor("websiteUrl")}</FieldError>
            <FieldDescription>{t("websiteHint")}</FieldDescription>
          </Field>
          {(["termsUrl", "privacyUrl"] as const).map((field) => (
            <Field key={field} data-invalid={!!errorFor(field) || undefined}>
              <FieldLabel htmlFor={field}>{t(field)}</FieldLabel>
              <Input
                id={field}
                maxLength={MAX_URL_LENGTH}
                name={field}
                type="url"
                defaultValue={settings[field] ?? ""}
                placeholder="https://www.example.be/…"
                {...invalidProps(field, errorFor(field))}
              />
              <FieldError id={errorId(field)}>{errorFor(field)}</FieldError>
              <FieldDescription>{t(`${field}Hint`)}</FieldDescription>
            </Field>
          ))}
          <SaveBar pending={pending} status={status} />
        </FieldGroup>
      </form>
    </Section>
  );
}
