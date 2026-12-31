"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { errorId, invalidProps, localizedFields, submitHandler, useProblemText } from "@/lib/forms";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { ADDRESS_LIMITS, MAX_TITLE_LENGTH } from "@/core/constants";
import { SaveBar, Section, StatusAlert, type Status } from "@/components/dashboard/page-parts";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ADDRESS_COUNTRIES, DEFAULT_COUNTRY } from "@/core/address";
import { LOCALES, LOCALE_NAMES } from "@/core/locale";
import { VAT_RATES } from "@/core/money";
import { MAX_SEAT_HOLD_MINUTES, MIN_SEAT_HOLD_MINUTES } from "@/core/orders";
import { LEGAL_FORMS, normalizeEnterpriseNumber, vatNumberFor } from "@/core/organization";
import { type OrganizationSettingsView } from "@/modules/organization";
import { useSaveSettings } from "./use-save-settings";
import { LocaleFields } from "@/components/common/locale";
import { MailIcon } from "lucide-react";
import { apiRequest } from "@/lib/api-client";
import { BusyButton } from "@/components/common/busy-button";

export function GeneralForm({ settings }: { settings: OrganizationSettingsView }) {
  const t = useTranslations("settings.general");
  const { save, pending, status, errorFor } = useSaveSettings();
  const [vatLiable, setVatLiable] = useState(settings.vatLiable);
  const [enterpriseNumber, setEnterpriseNumber] = useState(settings.enterpriseNumber ?? "");
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty || pending);
  const normalized = normalizeEnterpriseNumber(enterpriseNumber);
  // Checked while typing; the server's answer only matters for what it checks itself.
  const enterpriseNumberError = enterpriseNumber.trim() !== "" && !normalized ? t("enterpriseNumberInvalid") : errorFor("enterpriseNumber");

  function onSubmit(form: FormData) {
    // The error is already shown at the field.
    if (enterpriseNumberError) return;
    const text = (key: string) => String(form.get(key) ?? "").trim();
    const street = text("street");
    const postalCode = text("postalCode");
    const city = text("city");
    // Cleared before sending: what is typed while the answer is on its way is unsaved again.
    setDirty(false);
    void save({
      name: text("name"),
      displayName: localizedFields(LOCALES, (l) => text(`displayName.${l}`)),
      contactEmail: text("contactEmail") || null,
      legalForm: text("legalForm") || null,
      enterpriseNumber: text("enterpriseNumber") || null,
      vatLiable,
      ...(vatLiable ? { defaultVatRate: Number(form.get("defaultVatRate")) } : {}),
      vatNumber: vatLiable ? text("vatNumber") || (normalized ? vatNumberFor(normalized) : null) : null,
      address: street || postalCode || city ? { street, postalCode, city, country: text("country") } : null,
    }).then((ok) => !ok && setDirty(true));
  }

  return (
    <Section title={t("title")} description={t("description")}>
      <form onSubmit={submitHandler(onSubmit)} onInput={() => setDirty(true)}>
        <FieldGroup>
          <Field data-invalid={!!errorFor("name") || undefined}>
            <FieldLabel htmlFor="name">{t("name")}</FieldLabel>
            <Input
              id="name"
              name="name"
              defaultValue={settings.name}
              maxLength={MAX_TITLE_LENGTH}
              required
              {...invalidProps("name", errorFor("name"))}
            />
            <FieldError id={errorId("name")}>{errorFor("name")}</FieldError>
            <FieldDescription>{t("nameHint")}</FieldDescription>
          </Field>
          <FieldSet>
            <FieldLegend variant="label">{t("displayName")}</FieldLegend>
            <FieldDescription>{t("displayNameHint")}</FieldDescription>
            {LOCALES.map((l) => (
              <Field key={l} orientation="horizontal" data-invalid={!!errorFor(`displayName.${l}`) || undefined}>
                <FieldLabel htmlFor={`displayName.${l}`} className="w-24 shrink-0 font-normal">
                  {LOCALE_NAMES[l]}
                </FieldLabel>
                <Input
                  id={`displayName.${l}`}
                  name={`displayName.${l}`}
                  lang={l}
                  defaultValue={settings.displayName[l] ?? ""}
                  placeholder={settings.name}
                  maxLength={MAX_TITLE_LENGTH}
                  {...invalidProps(`displayName.${l}`, errorFor(`displayName.${l}`))}
                />
                <FieldError id={errorId(`displayName.${l}`)}>{errorFor(`displayName.${l}`)}</FieldError>
              </Field>
            ))}
          </FieldSet>
          <Field data-invalid={!!errorFor("contactEmail") || undefined}>
            <FieldLabel htmlFor="contactEmail">{t("contactEmail")}</FieldLabel>
            <Input
              id="contactEmail"
              name="contactEmail"
              type="email"
              maxLength={254}
              defaultValue={settings.contactEmail ?? ""}
              {...invalidProps("contactEmail", errorFor("contactEmail"))}
            />
            <FieldError id={errorId("contactEmail")}>{errorFor("contactEmail")}</FieldError>
            <FieldDescription>{t("contactEmailHint")}</FieldDescription>
          </Field>
          <Field data-invalid={!!errorFor("legalForm") || undefined}>
            <FieldLabel htmlFor="legalForm">{t("legalForm")}</FieldLabel>
            <NativeSelect
              id="legalForm"
              name="legalForm"
              defaultValue={settings.legalForm ?? ""}
              {...invalidProps("legalForm", errorFor("legalForm"))}
            >
              <option value="">{t("legalForms.none")}</option>
              {LEGAL_FORMS.map((f) => (
                <option key={f} value={f}>
                  {t(`legalForms.${f}`)}
                </option>
              ))}
            </NativeSelect>
            <FieldError id={errorId("legalForm")}>{errorFor("legalForm")}</FieldError>
          </Field>
          <Field data-invalid={!!enterpriseNumberError || undefined}>
            <FieldLabel htmlFor="enterpriseNumber">{t("enterpriseNumber")}</FieldLabel>
            <Input
              id="enterpriseNumber"
              name="enterpriseNumber"
              value={enterpriseNumber}
              onChange={(e) => setEnterpriseNumber(e.target.value)}
              placeholder="0123.456.789"
              {...invalidProps("enterpriseNumber", enterpriseNumberError)}
            />
            {enterpriseNumberError ? (
              <FieldError id={errorId("enterpriseNumber")}>{enterpriseNumberError}</FieldError>
            ) : (
              <FieldDescription>{t("enterpriseNumberHint")}</FieldDescription>
            )}
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={vatLiable} onChange={(e) => setVatLiable(e.target.checked)} />
            {t("vatLiable")}
          </label>
          {vatLiable && (
            <Field data-invalid={!!errorFor("vatNumber") || undefined}>
              <FieldLabel htmlFor="vatNumber">{t("vatNumber")}</FieldLabel>
              <Input
                id="vatNumber"
                name="vatNumber"
                defaultValue={settings.vatNumber ?? ""}
                placeholder={normalized ? vatNumberFor(normalized) : "BE0123456789"}
                {...invalidProps("vatNumber", errorFor("vatNumber"))}
              />
              <FieldError id={errorId("vatNumber")}>{errorFor("vatNumber")}</FieldError>
              <FieldDescription>{t("vatNumberHint")}</FieldDescription>
            </Field>
          )}
          {vatLiable && (
            <Field>
              <FieldLabel htmlFor="defaultVatRate">{t("defaultVatRate")}</FieldLabel>
              <NativeSelect id="defaultVatRate" name="defaultVatRate" defaultValue={settings.defaultVatRate}>
                {VAT_RATES.map((rate) => (
                  <option key={rate} value={rate}>
                    {t("vatRate", { rate })}
                  </option>
                ))}
              </NativeSelect>
              <FieldDescription>{t("defaultVatRateHint")}</FieldDescription>
            </Field>
          )}
          <FieldSet>
            <FieldLegend variant="label">{t("address")}</FieldLegend>
            <Field data-invalid={!!errorFor("address.street") || undefined}>
              <FieldLabel htmlFor="street" className="font-normal">
                {t("street")}
              </FieldLabel>
              <Input
                id="street"
                name="street"
                maxLength={ADDRESS_LIMITS.street}
                defaultValue={settings.address?.street ?? ""}
                autoComplete="street-address"
                {...invalidProps("street", errorFor("address.street"))}
              />
              <FieldError id={errorId("street")}>{errorFor("address.street")}</FieldError>
            </Field>
            <div className="grid gap-4 sm:grid-cols-[8rem_1fr_8rem]">
              <Field data-invalid={!!errorFor("address.postalCode") || undefined}>
                <FieldLabel htmlFor="postalCode" className="font-normal">
                  {t("postalCode")}
                </FieldLabel>
                <Input
                  id="postalCode"
                  name="postalCode"
                  maxLength={ADDRESS_LIMITS.postalCode}
                  defaultValue={settings.address?.postalCode ?? ""}
                  autoComplete="postal-code"
                  {...invalidProps("postalCode", errorFor("address.postalCode"))}
                />
                <FieldError id={errorId("postalCode")}>{errorFor("address.postalCode")}</FieldError>
              </Field>
              <Field data-invalid={!!errorFor("address.city") || undefined}>
                <FieldLabel htmlFor="city" className="font-normal">
                  {t("city")}
                </FieldLabel>
                <Input
                  id="city"
                  name="city"
                  maxLength={ADDRESS_LIMITS.city}
                  defaultValue={settings.address?.city ?? ""}
                  autoComplete="address-level2"
                  {...invalidProps("city", errorFor("address.city"))}
                />
                <FieldError id={errorId("city")}>{errorFor("address.city")}</FieldError>
              </Field>
              <Field data-invalid={!!errorFor("address.country") || undefined}>
                <FieldLabel htmlFor="country" className="font-normal">
                  {t("country")}
                </FieldLabel>
                <NativeSelect
                  id="country"
                  name="country"
                  defaultValue={settings.address?.country ?? DEFAULT_COUNTRY}
                  {...invalidProps("country", errorFor("address.country"))}
                >
                  {ADDRESS_COUNTRIES.map((c) => (
                    <option key={c} value={c}>
                      {t(`countries.${c}`)}
                    </option>
                  ))}
                </NativeSelect>
                <FieldError id={errorId("country")}>{errorFor("address.country")}</FieldError>
              </Field>
            </div>
          </FieldSet>
          <SaveBar pending={pending} status={status} />
        </FieldGroup>
      </form>
    </Section>
  );
}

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

/** How long a buyer may take over an order. */
export function OrderingForm({ settings }: { settings: OrganizationSettingsView }) {
  const t = useTranslations("settings.ordering");
  const { save, pending, status, errorFor } = useSaveSettings();
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty || pending);
  const bounds = { min: MIN_SEAT_HOLD_MINUTES, max: MAX_SEAT_HOLD_MINUTES };

  function onSubmit(form: FormData) {
    // Cleared before sending: what is typed while the answer is on its way is unsaved again.
    setDirty(false);
    void save({ seatHoldMinutes: Number(form.get("seatHoldMinutes")) }).then((ok) => !ok && setDirty(true));
  }

  return (
    <Section title={t("title")} description={t("description")}>
      <form onSubmit={submitHandler(onSubmit)} onInput={() => setDirty(true)}>
        <FieldGroup>
          <Field data-invalid={!!errorFor("seatHoldMinutes") || undefined}>
            <FieldLabel htmlFor="seatHoldMinutes">{t("seatHoldMinutes")}</FieldLabel>
            <Input
              id="seatHoldMinutes"
              name="seatHoldMinutes"
              type="number"
              {...bounds}
              required
              defaultValue={settings.seatHoldMinutes}
              className="w-24"
              {...invalidProps("seatHoldMinutes", errorFor("seatHoldMinutes"))}
            />
            <FieldError id={errorId("seatHoldMinutes")}>{errorFor("seatHoldMinutes")}</FieldError>
            <FieldDescription>{t("seatHoldMinutesHint", bounds)}</FieldDescription>
          </Field>
          <SaveBar pending={pending} status={status} />
        </FieldGroup>
      </form>
    </Section>
  );
}

/** Sends a test mail to yourself, to check the SMTP settings of this instance. */
export function TestMail({ email }: { email: string }) {
  const t = useTranslations("settings.mail");
  const problemText = useProblemText();
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);

  async function send() {
    setPending(true);
    setStatus(null);
    const result = await apiRequest("POST", "/mail/test");
    setPending(false);
    setStatus(result.ok ? { ok: true, text: t("sent", { email }) } : { ok: false, text: problemText(result.problem) });
  }

  return (
    <Section title={t("title")} description={t("description")}>
      <div className="space-y-4">
        <BusyButton variant="outline" onClick={send} pending={pending}>
          <MailIcon />
          {t("send")}
        </BusyButton>
        <StatusAlert status={status} />
      </div>
    </Section>
  );
}
