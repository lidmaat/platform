"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { LocalizedNameFields } from "@/components/dashboard/crud";
import { FormError, SaveBar, Section } from "@/components/dashboard/page-parts";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ROUTES } from "@/core/constants";
import { DISCOUNT_CODE, DISCOUNT_KINDS, type DiscountKind, MAX_DISCOUNT_CODE_LENGTH, normalizeCode } from "@/core/discounts";
import { type Locale, orderLocales } from "@/core/locale";
import { centsToInput, parseEuros } from "@/core/money";
import { resolveText } from "@/core/text";
import { apiRequest } from "@/lib/api-client";
import { errorId, invalidProps, localizedFields, oneOf, submitHandler, useApiAction } from "@/lib/forms";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { zonedInput, zonedInputTime } from "@/lib/zoned-input";
import type { Discount, DiscountChoice } from "@/modules/discounts";

type Limit = "minTickets" | "minDates" | "maxTicketsPerOrder" | "maxUses";

export function DiscountForm({
  discount,
  choices,
  locales,
  defaultLocale,
  timeZone,
}: {
  /** Left out: a new one. */
  discount?: Discount;
  choices: DiscountChoice[];
  locales: readonly Locale[];
  defaultLocale: Locale;
  timeZone: string;
}) {
  const t = useTranslations("discounts.form");
  const router = useRouter();
  const ordered = orderLocales({ locales, defaultLocale });
  const { run, fail, pending, error, errorFor } = useApiAction({
    fields: { discount_code_taken: "code", code: "code", value: "value", validUntil: "validUntil", targets: "targets" },
  });
  const [withCode, setWithCode] = useState(discount?.code != null);
  const [kind, setKind] = useState<DiscountKind>(discount?.kind ?? "percentage");
  const [allTickets, setAllTickets] = useState(discount?.allTickets ?? true);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  useUnsavedGuard(dirty);
  const chosen = new Set(discount ? Object.values(discount.targets).flat() : []);

  async function onSubmit(form: FormData) {
    setSaved(false);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const code = withCode ? normalizeCode(text("code")) : null;
    if (code !== null && !DISCOUNT_CODE.test(code)) return fail(t("codeInvalid"), "code");
    const value = kind === "amount" ? parseEuros(text("value")) : /^\d+$/.test(text("value")) ? Number(text("value")) : null;
    if (!value || (kind === "percentage" && value > 100))
      return fail(t(kind === "percentage" ? "percentageInvalid" : "amountInvalid"), "value");
    const validFrom = zonedInputTime(text("validFrom"), timeZone);
    const validUntil = zonedInputTime(text("validUntil"), timeZone);
    if (validFrom && validUntil && validFrom >= validUntil) return fail(t("periodInvalid"), "validUntil");
    const all = (name: string) => form.getAll(name).map(String);
    const targets = { eventIds: all("event"), subscriptionIds: all("subscription"), ticketTypeIds: all("ticketType") };
    if (!allTickets && Object.values(targets).flat().length === 0) return fail(t("targetsRequired"), "targets");
    const limit = (name: Limit) => (text(name) ? Number(text(name)) : null);
    const body = {
      name: localizedFields(ordered, (l) => text(`name-${l}`)),
      code,
      active: form.has("active"),
      kind,
      value,
      combinable: form.has("combinable"),
      allTickets,
      targets,
      minTickets: limit("minTickets"),
      minDates: limit("minDates"),
      maxTicketsPerOrder: limit("maxTicketsPerOrder"),
      maxUses: limit("maxUses"),
      validFrom,
      validUntil,
    };
    // Before the call: what is typed while it runs is unsaved again.
    setDirty(false);
    const ok = await run(() =>
      discount ? apiRequest("PUT", "/discounts/{id}", { params: { id: discount.id }, body }) : apiRequest("POST", "/discounts", { body }),
    );
    if (!ok) return setDirty(true);
    setSaved(true);
    if (!discount) router.push(ROUTES.discounts);
  }

  const limitField = (name: Limit, hint: string) => (
    <Field>
      <FieldLabel htmlFor={name}>{t(name)}</FieldLabel>
      <Input
        id={name}
        name={name}
        type="number"
        inputMode="numeric"
        min={1}
        max={100000}
        step={1}
        defaultValue={discount?.[name] ?? ""}
        placeholder={t("noLimit")}
        className="w-40"
        aria-describedby={`${name}-hint`}
      />
      <FieldDescription id={`${name}-hint`}>{hint}</FieldDescription>
    </Field>
  );
  const radio = (name: string, options: { label: string; checked: boolean; onChoose: () => void }[], legend: string) => (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      {options.map((o) => (
        <label key={o.label} className="flex items-center gap-2 text-sm">
          <input type="radio" name={name} checked={o.checked} onChange={o.onChoose} className="size-4" />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
  const nameOf = (c: { name: DiscountChoice["name"] }) => resolveText(c.name, defaultLocale, defaultLocale);

  return (
    <form onSubmit={submitHandler(onSubmit)} onChange={() => setDirty(true)} className="max-w-3xl space-y-10">
      <Section title={t("general")}>
        <FieldGroup>
          <LocalizedNameFields
            id={(field) => field}
            ordered={ordered}
            value={discount?.name}
            label={(language) => t("name", { language })}
            optional={t("optional")}
            placeholder={t("namePlaceholder")}
            errorFor={errorFor}
            autoFocus={!discount}
          />
          {radio(
            "how",
            [
              { label: t("automatic"), checked: !withCode, onChoose: () => setWithCode(false) },
              { label: t("withCode"), checked: withCode, onChoose: () => setWithCode(true) },
            ],
            t("how"),
          )}
          {withCode && (
            <Field data-invalid={!!errorFor("code") || undefined}>
              <FieldLabel htmlFor="code">{t("code")}</FieldLabel>
              <Input
                id="code"
                name="code"
                defaultValue={discount?.code ?? ""}
                placeholder="LEDEN"
                required
                maxLength={MAX_DISCOUNT_CODE_LENGTH}
                autoComplete="off"
                spellCheck={false}
                className="w-60 uppercase placeholder:normal-case"
                {...invalidProps("code", errorFor("code"))}
              />
              <FieldError id={errorId("code")}>{errorFor("code")}</FieldError>
              <FieldDescription>{t("codeHint")}</FieldDescription>
            </Field>
          )}
          <Field data-invalid={!!errorFor("value") || undefined}>
            <FieldLabel htmlFor="value">{t("value")}</FieldLabel>
            <div className="flex gap-2">
              <Input
                id="value"
                name="value"
                inputMode="decimal"
                key={kind}
                defaultValue={discount?.kind === kind ? (kind === "amount" ? centsToInput(discount.value) : discount.value) : ""}
                placeholder={kind === "amount" ? "3,00" : "10"}
                required
                className="w-28"
                {...invalidProps("value", errorFor("value"))}
              />
              <NativeSelect
                aria-label={t("kind")}
                value={kind}
                onChange={(e) => setKind(oneOf(DISCOUNT_KINDS, e.target.value) ?? "percentage")}
              >
                {DISCOUNT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(`kinds.${k}`)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <FieldError id={errorId("value")}>{errorFor("value")}</FieldError>
          </Field>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="combinable" defaultChecked={discount?.combinable ?? false} className="mt-0.5 size-4" />
            <span>
              {t("combinable")}
              <span className="block text-muted-foreground">{t("combinableHint")}</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="active" defaultChecked={discount?.active ?? true} className="mt-0.5 size-4" />
            <span>
              {t("active")}
              <span className="block text-muted-foreground">{t("activeHint")}</span>
            </span>
          </label>
        </FieldGroup>
      </Section>

      <Section title={t("targets")} description={t("targetsHint")}>
        <div className="space-y-4">
          {radio(
            "scope",
            [
              { label: t("allTickets"), checked: allTickets, onChoose: () => setAllTickets(true) },
              { label: t("onlySome"), checked: !allTickets, onChoose: () => setAllTickets(false) },
            ],
            t("scope"),
          )}
          {!allTickets &&
            (choices.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("noChoices")}</p>
            ) : (
              <ul className="max-h-96 space-y-3 overflow-y-auto rounded-xl border p-4 text-sm">
                {choices.map((c) => (
                  <li key={c.id} className="space-y-1">
                    <label className="flex items-center gap-2 font-medium">
                      <input type="checkbox" name={c.kind} value={c.id} defaultChecked={chosen.has(c.id)} className="size-4" />
                      {t(c.kind === "event" ? "wholeEvent" : "wholeSubscription", { name: nameOf(c) })}
                    </label>
                    {c.types.map((type) => (
                      <label key={type.id} className="ml-6 flex items-center gap-2">
                        <input type="checkbox" name="ticketType" value={type.id} defaultChecked={chosen.has(type.id)} className="size-4" />
                        {nameOf(type)}
                      </label>
                    ))}
                  </li>
                ))}
              </ul>
            ))}
          <FieldError id={errorId("targets")}>{errorFor("targets")}</FieldError>
        </div>
      </Section>

      <Section title={t("conditions")} description={t("conditionsHint")}>
        <div className="grid gap-6 sm:grid-cols-2">
          {limitField("minTickets", t("minTicketsHint"))}
          {limitField("minDates", t("minDatesHint"))}
          {(["validFrom", "validUntil"] as const).map((field) => (
            <Field key={field} data-invalid={!!errorFor(field) || undefined}>
              <FieldLabel htmlFor={field}>{t(field)}</FieldLabel>
              <Input
                id={field}
                name={field}
                type="datetime-local"
                defaultValue={zonedInput(discount?.[field] ?? null, timeZone)}
                {...invalidProps(field, errorFor(field))}
              />
              <FieldError id={errorId(field)}>{errorFor(field)}</FieldError>
            </Field>
          ))}
        </div>
      </Section>

      <Section title={t("limits")}>
        <div className="grid gap-6 sm:grid-cols-2">
          {limitField("maxTicketsPerOrder", t("maxTicketsPerOrderHint"))}
          {limitField("maxUses", t("maxUsesHint"))}
        </div>
      </Section>

      <div className="space-y-4">
        <FormError message={error} />
        <SaveBar
          pending={pending}
          status={saved && !error ? { ok: true, text: t("saved") } : null}
          label={discount ? undefined : t("create")}
        />
      </div>
    </form>
  );
}
