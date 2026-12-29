"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { LEAVING, oneOf, submitHandler, useProblemText } from "@/lib/forms";
import { PasswordPair, useAuthForm } from "@/components/auth/auth-forms";
import { useRouter } from "next/navigation";
import { MAX_NAME_LENGTH, MAX_TITLE_LENGTH, MIN_PASSWORD_LENGTH, ROUTES } from "@/core/constants";
import { authClient } from "@/lib/auth-client";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LocaleFields } from "@/components/common/locale";
import { DEFAULT_LOCALE, isLocale, LOCALES } from "@/core/locale";
import { apiRequest } from "@/lib/api-client";
import { parseSetupFragment } from "@/lib/setup-link";
import { FormError } from "@/components/dashboard/page-parts";
import { NativeSelect } from "@/components/ui/native-select";
import { PAYMENT_MODES } from "@/core/payments";
import type { ProviderView } from "@/modules/payments";
import { BusyButton } from "@/components/common/busy-button";

// The fragment as it was when the page loaded. Kept, because the address bar is cleaned right after: the next render must still see it.
let loadedFragment: string | undefined;
const readFragment = () => (loadedFragment ??= window.location.hash);
const noSubscription = () => () => {};

export function SetupForm({
  codeSource,
  providers,
  production,
}: {
  codeSource: "env" | "log";
  providers: ProviderView[];
  /** Production is live: no test/live choice. */
  production: boolean;
}) {
  const t = useTranslations("setup");
  const tPayments = useTranslations("settings.payments");
  const problemText = useProblemText();
  const router = useRouter();
  const { pending, error, mismatch, passwordsMatch, submit } = useAuthForm();
  // A setup link carries the code and some details in the fragment. The server renders without it; the browser reads it, and
  // the effect then takes it out of the address bar (the value stays here, see `readFragment`).
  const fragment = useSyncExternalStore(noSubscription, readFragment, () => "");
  const prefill = useMemo(() => parseSetupFragment(fragment), [fragment]);
  useEffect(() => {
    const { hash, pathname, search } = window.location;
    if (hash) history.replaceState(null, "", pathname + search);
  }, []);
  const prefilled = Object.values(prefill).some(Boolean);
  const [providerId, setProviderId] = useState("");
  const chosen = providers.find((p) => p.id === providerId);

  function onSubmit(form: FormData) {
    const text = (key: string) => String(form.get(key) ?? "");
    if (!passwordsMatch(form)) return;
    return submit(async () => {
      const email = text("email");
      const password = text("password");
      const result = await apiRequest("POST", "/setup", {
        body: {
          setupCode: text("code"),
          organization: {
            name: text("organizationName"),
            defaultLocale: oneOf(LOCALES, text("defaultLocale")) ?? DEFAULT_LOCALE,
            enabledLocales: form.getAll("enabledLocales").filter(isLocale),
          },
          admin: { name: text("name"), email, password },
          // Optional: left on "later", nothing is sent and publishing paid events waits until it is set up in Settings.
          ...(chosen && {
            payment: {
              provider: chosen.id,
              mode: production ? "live" : (oneOf(PAYMENT_MODES, text("paymentMode")) ?? "test"),
              settings: Object.fromEntries(chosen.settings.map((s) => [s.key, text(`payment-${s.key}`)])),
            },
          }),
        },
      });

      if (!result.ok) {
        const { code } = result.problem;
        if (code === "already_set_up") {
          router.replace(ROUTES.login);
          return LEAVING;
        }
        return problemText(result.problem);
      }

      // Setup does not sign in; do that now with the new account.
      const signIn = await authClient.signIn.email({ email, password });
      router.replace(signIn.error ? ROUTES.login : ROUTES.dashboard);
      router.refresh();
      return LEAVING;
    });
  }

  return (
    <form key={prefilled ? "prefilled" : "empty"} onSubmit={submitHandler(onSubmit)}>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="code">{t("code")}</FieldLabel>
          <Input id="code" name="code" autoComplete="off" defaultValue={prefill.code} required autoFocus={!prefill.code} />
          <FieldDescription>
            {prefill.code ? t("codeFromLink") : codeSource === "env" ? t("codeFromEnv") : t("codeFromLog")}
          </FieldDescription>
        </Field>

        <FieldSet>
          <FieldLegend>{t("organization")}</FieldLegend>
          <Field>
            <FieldLabel htmlFor="organizationName">{t("organizationName")}</FieldLabel>
            <Input
              id="organizationName"
              name="organizationName"
              placeholder={t("organizationNamePlaceholder")}
              maxLength={MAX_TITLE_LENGTH}
              defaultValue={prefill.organizationName}
              required
            />
          </Field>
          <LocaleFields
            defaultLocale={prefill.defaultLocale ?? DEFAULT_LOCALE}
            enabledLocales={LOCALES}
            labels={{ defaultLocale: t("defaultLocale"), enabledLocales: t("enabledLocales"), enabledLocalesHint: t("enabledLocalesHint") }}
          />
        </FieldSet>

        <FieldSet>
          <FieldLegend>{t("firstAdmin")}</FieldLegend>
          <Field>
            <FieldLabel htmlFor="name">{t("name")}</FieldLabel>
            <Input id="name" name="name" autoComplete="name" maxLength={MAX_NAME_LENGTH} defaultValue={prefill.adminName} required />
          </Field>
          <Field>
            <FieldLabel htmlFor="email">{t("email")}</FieldLabel>
            <Input id="email" name="email" type="email" autoComplete="username" defaultValue={prefill.adminEmail} required />
          </Field>
          <PasswordPair
            labels={{
              password: t("password"),
              hint: t("passwordHint", { min: MIN_PASSWORD_LENGTH }),
              confirm: t("confirmPassword"),
              mismatch: t("passwordMismatch"),
            }}
            mismatch={mismatch}
          />
        </FieldSet>

        <FieldSet>
          <FieldLegend>{t("payment.title")}</FieldLegend>
          <FieldDescription>{t("payment.description")}</FieldDescription>
          <Field>
            <FieldLabel htmlFor="paymentProvider">{t("payment.provider")}</FieldLabel>
            <NativeSelect id="paymentProvider" value={providerId} onChange={(e) => setProviderId(e.target.value)}>
              <option value="">{t("payment.later")}</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {tPayments(`providers.${p.id as "stripe" | "bancontact_pay"}.name`)}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {chosen && (
            <>
              <FieldDescription>{tPayments(`providers.${chosen.id as "stripe" | "bancontact_pay"}.description`)}</FieldDescription>
              {!production && (
                <Field>
                  <FieldLabel htmlFor="paymentMode">{tPayments("mode")}</FieldLabel>
                  <NativeSelect id="paymentMode" name="paymentMode" defaultValue="test">
                    {PAYMENT_MODES.map((m) => (
                      <option key={m} value={m}>
                        {tPayments(`modes.${m}`)}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              )}
              {chosen.settings.map((s) => (
                <Field key={s.key}>
                  <FieldLabel htmlFor={`payment-${s.key}`}>{tPayments(`settingLabels.${s.key as "apiKey" | "webhookSecret"}`)}</FieldLabel>
                  <Input
                    id={`payment-${s.key}`}
                    name={`payment-${s.key}`}
                    type={s.secret ? "password" : "text"}
                    autoComplete="off"
                    maxLength={2000}
                    required
                  />
                </Field>
              ))}
              {chosen.callbackUrl && (
                <Field>
                  <FieldLabel htmlFor="paymentCallback">{tPayments("callbackUrl")}</FieldLabel>
                  <Input id="paymentCallback" readOnly value={chosen.callbackUrl} />
                  <FieldDescription>{tPayments("callbackHint")}</FieldDescription>
                </Field>
              )}
            </>
          )}
        </FieldSet>

        <FormError message={error} />
        <BusyButton type="submit" pending={pending}>
          {t("submit")}
        </BusyButton>
      </FieldGroup>
    </form>
  );
}
