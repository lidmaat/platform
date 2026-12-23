"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { errorId, invalidProps, submitHandler } from "@/lib/forms";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { SaveBar, Section } from "@/components/dashboard/page-parts";
import { LocaleFields } from "@/components/common/locale";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { type OrganizationSettingsView } from "@/modules/organization";
import { useSaveSettings } from "./use-save-settings";

/** `zones` comes from the server (timeZoneOptions): the browser's list can differ from Node's. */
export function LocaleForm({ settings, zones }: { settings: OrganizationSettingsView; zones: string[] }) {
  const t = useTranslations("settings.locales");
  const { save, pending, status, errorFor } = useSaveSettings();
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty || pending);

  function onSubmit(form: FormData) {
    // Cleared before sending: what is typed while the answer is on its way is unsaved again.
    setDirty(false);
    void save({
      defaultLocale: String(form.get("defaultLocale")),
      enabledLocales: form.getAll("enabledLocales").map(String),
      timezone: String(form.get("timezone")),
    }).then((ok) => !ok && setDirty(true));
  }

  return (
    <Section title={t("title")} description={t("description")}>
      <form onSubmit={submitHandler(onSubmit)} onInput={() => setDirty(true)}>
        <FieldGroup>
          <LocaleFields
            defaultLocale={settings.defaultLocale}
            enabledLocales={settings.enabledLocales}
            labels={{
              defaultLocale: t("defaultLocale"),
              defaultLocaleHint: t("defaultLocaleHint"),
              enabledLocales: t("enabledLocales"),
              enabledLocalesHint: t("enabledLocalesHint"),
            }}
          />
          <Field data-invalid={!!errorFor("timezone") || undefined}>
            <FieldLabel htmlFor="timezone">{t("timezone")}</FieldLabel>
            <NativeSelect
              id="timezone"
              name="timezone"
              defaultValue={settings.timezone}
              {...invalidProps("timezone", errorFor("timezone"))}
            >
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z.replace(/_/g, " ")}
                </option>
              ))}
            </NativeSelect>
            <FieldError id={errorId("timezone")}>{errorFor("timezone")}</FieldError>
            <FieldDescription>{t("timezoneHint")}</FieldDescription>
          </Field>
          <SaveBar pending={pending} status={status} />
        </FieldGroup>
      </form>
    </Section>
  );
}
