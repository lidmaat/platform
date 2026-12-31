"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Section, StatusAlert, type Status } from "@/components/dashboard/page-parts";
import { Badge } from "@/components/ui/badge";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { PAYMENT_MODES, type PaymentMode } from "@/core/payments";
import { apiRequest } from "@/lib/api-client";
import { submitHandler, useProblemText, useSubmit } from "@/lib/forms";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { cn } from "@/lib/utils";
import type { ProviderView } from "@/modules/payments";
import { BusyButton } from "@/components/common/busy-button";

/** How the organization is connected to each payment provider (design doc 02 §2.10). The providers are tiles
 *  to pick from (icon, name, status); the chosen one's settings open below it. Adding a provider is a
 *  module in `providers/`, a line in the registry, and a tile here (icon + texts). */
export function PaymentsForm({
  providers,
  production,
}: {
  providers: ProviderView[];
  /** Production has no test/live choice: it is live. */ production: boolean;
}) {
  const t = useTranslations("settings.payments");
  // New payments go to the first switched-on provider in preference order (PROVIDER_PREFERENCE).
  const activeId = providers.find((p) => p.enabled)?.id ?? null;
  const [selectedId, setSelectedId] = useState<string | null>(activeId ?? providers[0]?.id ?? null);
  const selected = providers.find((p) => p.id === selectedId) ?? providers[0] ?? null;
  return (
    <Section title={t("title")} description={t("description")}>
      <p className="text-sm text-muted-foreground">{t("pickerHint")}</p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {providers.map((p) => (
          <ProviderTile
            key={p.id}
            provider={p}
            active={p.id === activeId}
            selected={p.id === selected?.id}
            onSelect={() => setSelectedId(p.id)}
          />
        ))}
      </div>
      {/* All of them: a key typed for one provider is still there after a look at another. */}
      {providers.map((p) => (
        <div key={p.id} hidden={p.id !== selected?.id}>
          <ProviderCard provider={p} active={p.id === activeId} production={production} />
        </div>
      ))}
    </Section>
  );
}

/** The brand tile of a provider: a colored square with its letter(s). No outside images, so no CSP change. */
const BRANDS: Record<string, { bg: string; fg: string; label: string }> = {
  stripe: { bg: "#635bff", fg: "#ffffff", label: "S" },
  bancontact_pay: { bg: "#005498", fg: "#ffd800", label: "B" },
};

function ProviderIcon({ providerId, className }: { providerId: string; className?: string }) {
  const brand = BRANDS[providerId] ?? { bg: "var(--muted)", fg: "var(--muted-foreground)", label: providerId.slice(0, 2).toUpperCase() };
  return (
    <span
      aria-hidden
      className={cn("flex size-10 shrink-0 items-center justify-center rounded-lg text-base font-bold", className)}
      style={{ backgroundColor: brand.bg, color: brand.fg }}
    >
      {brand.label}
    </span>
  );
}

/** One payment method as a tile: icon, name and what state it is in. Clicking it opens its settings below. */
function ProviderTile({
  provider,
  active,
  selected,
  onSelect,
}: {
  provider: ProviderView;
  active: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const t = useTranslations("settings.payments");
  const texts = providerTexts(t)[provider.id] ?? { name: provider.id, description: "" };
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        "flex flex-col items-start gap-2 rounded-xl border bg-card p-3 text-left shadow-xs transition-colors hover:bg-muted/50",
        selected ? "border-primary ring-2 ring-primary/30" : "border-border",
      )}
    >
      <span className="flex w-full items-center justify-between gap-2">
        <ProviderIcon providerId={provider.id} />
        {active ? <Badge>{t("activeBadge")}</Badge> : <Badge variant="outline">{t("inactiveBadge")}</Badge>}
      </span>
      <span className="text-sm font-medium">{texts.name}</span>
    </button>
  );
}

/** Names and descriptions per provider: a typed lookup, no casts on dynamic keys. */
function providerTexts(t: ReturnType<typeof useTranslations<"settings.payments">>) {
  return {
    bancontact_pay: { name: t("providers.bancontact_pay.name"), description: t("providers.bancontact_pay.description") },
    stripe: { name: t("providers.stripe.name"), description: t("providers.stripe.description") },
  } as Record<string, { name: string; description: string }>;
}

/** The settings of the chosen provider: mode, its fields, on/off, the callback address and save. */
function ProviderCard({ provider, active, production }: { provider: ProviderView; active: boolean; production: boolean }) {
  const t = useTranslations("settings.payments");
  const router = useRouter();
  const problemText = useProblemText();
  const { pending, submit } = useSubmit();
  const [status, setStatus] = useState<Status | null>(null);
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);
  const texts = providerTexts(t)[provider.id] ?? { name: provider.id, description: "" };
  const settingLabels: Record<string, string> = { apiKey: t("settingLabels.apiKey"), webhookSecret: t("settingLabels.webhookSecret") };
  const problem = provider.problem;
  const problemSetting = problem ? (settingLabels[problem.setting] ?? problem.setting) : null;
  const problemReason = problem
    ? problem.reason === "missing"
      ? t("problemMissing", { setting: problemSetting! })
      : problem.reason === "invalid"
        ? problem.setting === "apiKey" && provider.id === "stripe"
          ? t("problemInvalidRestrictedKey", { setting: problemSetting! })
          : t("problemInvalid", { setting: problemSetting! })
        : t("problemWrongMode", { setting: problemSetting! })
    : null;

  function onSubmit(form: FormData) {
    setStatus(null);
    // Before saving: what is typed meanwhile is unsaved again.
    setDirty(false);
    return submit(async () => {
      const settings: Record<string, string> = {};
      for (const s of provider.settings) settings[s.key] = String(form.get(s.key) ?? "");
      const result = await apiRequest("PUT", "/payment-providers/{id}", {
        params: { id: provider.id },
        // In production the environment choice is not shown: production is live.
        body: { mode: (production ? "live" : String(form.get("mode"))) as PaymentMode, enabled: form.get("enabled") === "on", settings },
      });
      if (!result.ok) {
        setDirty(true);
        setStatus({ ok: false, text: problemText(result.problem) });
        return;
      }
      setStatus({ ok: true, text: t("saved") });
      router.refresh();
    });
  }

  return (
    <form onSubmit={submitHandler(onSubmit)} onChange={() => setDirty(true)} className="space-y-4 rounded-xl border bg-card p-4 shadow-xs">
      <div className="flex items-start gap-3">
        <ProviderIcon providerId={provider.id} />
        <div className="space-y-1">
          <h3 className="font-semibold">
            {texts.name}
            {active && <Badge className="ml-2">{t("activeBadge")}</Badge>}
          </h3>
          <p className="text-sm text-muted-foreground">{texts.description}</p>
        </div>
      </div>
      <FieldGroup>
        {production ? (
          <Field>
            <FieldLabel>{t("mode")}</FieldLabel>
            <p className="text-sm text-muted-foreground">
              {t("modes.live")} — {t("productionModeHint")}
            </p>
          </Field>
        ) : (
          <Field>
            <FieldLabel htmlFor={`${provider.id}-mode`}>{t("mode")}</FieldLabel>
            <NativeSelect id={`${provider.id}-mode`} name="mode" defaultValue={provider.mode}>
              {PAYMENT_MODES.map((m) => (
                <option key={m} value={m}>
                  {t(`modes.${m}`)}
                </option>
              ))}
            </NativeSelect>
          </Field>
        )}
        {provider.settings.map((s) => (
          <Field key={s.key}>
            <FieldLabel htmlFor={`${provider.id}-${s.key}`}>{settingLabels[s.key] ?? s.key}</FieldLabel>
            <Input
              id={`${provider.id}-${s.key}`}
              name={s.key}
              // A secret is never sent back: the field is for a new one only.
              type={s.secret ? "password" : "text"}
              autoComplete="off"
              defaultValue={s.secret ? "" : (s.value ?? "")}
              placeholder={s.secret && s.set ? "••••••••" : undefined}
              maxLength={2000}
            />
            {s.secret && <FieldDescription>{s.set ? t("secretSet") : t("secretEmpty")}</FieldDescription>}
          </Field>
        ))}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="enabled" defaultChecked={provider.enabled} />
          {t("enabled")}
        </label>
        <Field>
          {provider.callbackUrl ? (
            <>
              <FieldLabel htmlFor={`${provider.id}-callback`}>{t("callbackUrl")}</FieldLabel>
              <Input id={`${provider.id}-callback`} readOnly value={provider.callbackUrl} />
              <FieldDescription>{t("callbackHint")}</FieldDescription>
            </>
          ) : (
            <>
              <p className="text-sm font-medium">{t("callbackUrl")}</p>
              <p className="text-sm text-muted-foreground">{t("noCallbackUrl")}</p>
            </>
          )}
        </Field>
        {provider.enabled && !provider.complete && problemReason && <p className="text-sm text-destructive">{problemReason}</p>}
        <StatusAlert status={status} />
        <div>
          <BusyButton type="submit" pending={pending}>
            {t("save")}
          </BusyButton>
        </div>
      </FieldGroup>
    </form>
  );
}
