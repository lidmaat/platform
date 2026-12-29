"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError, SaveBar, Section } from "@/components/dashboard/page-parts";
import { LocalizedNameFields } from "@/components/dashboard/crud";
import { readZonePrices, ZonePriceFields } from "@/components/dashboard/zone-prices";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { MAX_TITLE_LENGTH, ROUTES } from "@/core/constants";
import { TICKET_VISIBILITIES } from "@/core/events";
import { LOCALE_NAMES, type Locale, orderLocales } from "@/core/locale";
import { centsToInput, parseEuros } from "@/core/money";
import { MAX_SUBSCRIPTION_RATES, MIN_SUBSCRIPTION_DATES } from "@/core/subscriptions";
import { type LocalizedText, resolveText } from "@/core/text";
import { apiRequest } from "@/lib/api-client";
import { zonedInput, zonedInputTime } from "@/lib/zoned-input";
import { errorId, invalidProps, localizedFields, oneOf, submitHandler, useApiAction } from "@/lib/forms";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import type { EventZone } from "@/modules/events";
import type { Subscription, SubscriptionChoices, SubscriptionRate } from "@/modules/subscriptions";

type Languages = { ordered: Locale[]; defaultLocale: Locale };

/** A name or description of a rate in every language, on one line each. */
function TextFields({
  legend,
  hint,
  name,
  value,
  ordered,
  placeholder,
  required = false,
}: {
  legend: string;
  hint?: string;
  name: string;
  value?: LocalizedText;
  ordered: Locale[];
  placeholder?: string;
  required?: boolean;
}) {
  return (
    <FieldSet>
      <FieldLegend variant="label">{legend}</FieldLegend>
      {hint && <FieldDescription>{hint}</FieldDescription>}
      {ordered.map((l, i) => (
        <Field key={l} orientation="horizontal">
          <FieldLabel htmlFor={`${name}-${l}`} className="w-24 shrink-0 font-normal">
            {LOCALE_NAMES[l]}
          </FieldLabel>
          <Input
            id={`${name}-${l}`}
            name={`${name}-${l}`}
            lang={l}
            defaultValue={value?.[l] ?? ""}
            placeholder={i === 0 ? placeholder : undefined}
            required={required && i === 0}
            maxLength={MAX_TITLE_LENGTH}
          />
        </Field>
      ))}
    </FieldSet>
  );
}

function RateFields({
  prefix,
  rate,
  zones,
  errorFor,
  onRemove,
  ordered,
  defaultLocale,
}: {
  /** Before its field names. */
  prefix: string;
  rate?: SubscriptionRate;
  zones: EventZone[];
  errorFor: (field: string) => string | null;
  onRemove: () => void;
} & Languages) {
  const t = useTranslations("subscriptions.form");
  const tType = useTranslations("events.ticketTypes");
  const [asksName, setAsksName] = useState(rate?.requiresAttendeeName ?? false);
  const price = `${prefix}price`;
  return (
    <li className="space-y-5 rounded-xl border bg-card p-4">
      <TextFields
        legend={tType("name")}
        hint={t("rateNameHint")}
        name={`${prefix}name`}
        value={rate?.name}
        ordered={ordered}
        placeholder={tType("namePlaceholder")}
        required
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={!!errorFor(price) || undefined}>
          <FieldLabel htmlFor={price}>{t("ratePrice")}</FieldLabel>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">€</span>
            <Input
              id={price}
              name={price}
              inputMode="decimal"
              defaultValue={rate ? centsToInput(rate.priceCents) : ""}
              placeholder="90,00"
              required
              className="w-28"
              {...invalidProps(price, errorFor(price))}
            />
          </div>
          <FieldError id={errorId(price)}>{errorFor(price)}</FieldError>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${prefix}visibility`}>{tType("visibility")}</FieldLabel>
          <NativeSelect id={`${prefix}visibility`} name={`${prefix}visibility`} defaultValue={rate?.visibility ?? "public"}>
            {TICKET_VISIBILITIES.map((v) => (
              <option key={v} value={v}>
                {tType(`visibilities.${v}`)}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </div>
      <ZonePriceFields
        id={(field) => `${prefix}${field}`}
        prefix={prefix}
        zones={zones}
        value={rate?.zonePrices}
        defaultLocale={defaultLocale}
        errorFor={errorFor}
      />
      <TextFields
        legend={tType("description")}
        hint={tType("descriptionHint")}
        name={`${prefix}description`}
        value={rate?.description}
        ordered={ordered}
      />
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name={`${prefix}requiresAttendeeName`}
            checked={asksName}
            onChange={(e) => setAsksName(e.target.checked)}
            className="size-4"
          />
          {t("rateName")}
        </label>
        {asksName && (
          <label className="flex items-center gap-2 pl-6 text-sm">
            <input type="checkbox" name={`${prefix}buyerCanRename`} defaultChecked={rate?.buyerCanRename ?? false} className="size-4" />
            {tType("buyerCanRename")}
          </label>
        )}
      </div>
      <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
        <Trash2Icon />
        {t("rateRemove")}
      </Button>
    </li>
  );
}

type Row = { key: number; rate?: SubscriptionRate };

/** Adds a subscription, or changes `subscription`. Everything is saved together. */
export function SubscriptionForm({
  subscription,
  plans,
  locales,
  defaultLocale,
  timeZone,
}: {
  subscription?: Subscription;
  /** The seating plans with dates to choose; that of `subscription` is always one of them, with its own dates. */
  plans: SubscriptionChoices;
  locales: readonly Locale[];
  defaultLocale: Locale;
  timeZone: string;
}) {
  const t = useTranslations("subscriptions.form");
  const tType = useTranslations("events.ticketTypes");
  const format = useFormatter();
  const router = useRouter();
  const ordered = orderLocales({ locales, defaultLocale });
  const { run, pending, error, errorFor, fail } = useApiAction({
    refresh: false,
    fields: { subscription_dates_invalid: "dates", performanceIds: "dates", subscription_period: "salesEndAt" },
  });
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty || pending);
  const [planId, setPlanId] = useState(subscription?.seatingPlanId ?? plans[0]?.id ?? "");
  const plan = plans.find((p) => p.id === planId);
  const own = new Set(subscription?.dates.map((d) => d.performanceId));
  const locked = subscription?.locked ?? false;
  const [rows, setRows] = useState<Row[]>(() =>
    subscription?.rates.length ? subscription.rates.map((rate, key) => ({ key, rate })) : [{ key: 0 }],
  );
  const [nextKey, setNextKey] = useState(rows.length);

  async function onSubmit(form: FormData) {
    setSaved(false);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const performanceIds = form.getAll("date").map(String);
    if (!locked && performanceIds.length < MIN_SUBSCRIPTION_DATES) return fail(t("datesRequired"), "dates");
    const rates = [];
    for (const { key, rate } of rows) {
      const prefix = `rate-${key}-`;
      const priceCents = parseEuros(text(`${prefix}price`));
      if (priceCents === null || priceCents < 1) return fail(tType("priceInvalid"), `${prefix}price`);
      const { zonePrices, invalid } = readZonePrices(form, plan?.zones ?? [], { prefix, current: rate?.zonePrices });
      if (invalid) return fail(tType("priceInvalid"), invalid);
      rates.push({
        ...(rate ? { id: rate.id } : {}),
        name: localizedFields(ordered, (l) => text(`${prefix}name-${l}`)),
        description: localizedFields(ordered, (l) => text(`${prefix}description-${l}`)),
        priceCents,
        zonePrices,
        visibility: oneOf(TICKET_VISIBILITIES, form.get(`${prefix}visibility`)) ?? "public",
        requiresAttendeeName: form.get(`${prefix}requiresAttendeeName`) === "on",
        buyerCanRename: form.get(`${prefix}buyerCanRename`) === "on",
      });
    }
    const body = {
      name: localizedFields(ordered, (l) => text(`name-${l}`)),
      description: localizedFields(ordered, (l) => text(`description-${l}`)),
      salesStartAt: zonedInputTime(text("salesStartAt"), timeZone),
      salesEndAt: zonedInputTime(text("salesEndAt"), timeZone),
      rates,
    };
    setDirty(false);
    const answer: { slug?: string; rates?: SubscriptionRate[] } = {};
    const ok = await run(async () => {
      const result = subscription
        ? await apiRequest("PATCH", "/subscriptions/{id}", {
            params: { id: subscription.id },
            body: { ...body, ...(locked ? {} : { performanceIds }) },
          })
        : await apiRequest("POST", "/subscriptions", { body: { ...body, performanceIds } });
      if (result.ok) Object.assign(answer, { slug: result.data.slug, rates: result.data.rates });
      return result;
    });
    if (!ok) return setDirty(true);
    const savedKeys = rows.map((row) => row.key);
    if (!subscription) return router.push(ROUTES.subscription(answer.slug!));
    // New rates have an id now: saving again changes them instead of adding them once more.
    setRows((now) => now.map((row) => ({ key: row.key, rate: answer.rates?.[savedKeys.indexOf(row.key)] ?? row.rate })));
    setSaved(true);
    router.refresh();
  }

  return (
    <form onSubmit={submitHandler(onSubmit)} onChange={() => setDirty(true)} className="max-w-3xl space-y-10">
      <Section title={t("general")}>
        <FieldGroup>
          <LocalizedNameFields
            id={(field) => field}
            ordered={ordered}
            value={subscription?.name}
            label={(language) => t("name", { language })}
            optional={t("optional")}
            placeholder={t("namePlaceholder")}
            errorFor={errorFor}
            autoFocus={!subscription}
          />
          {ordered.map((l) => (
            <Field key={l}>
              <FieldLabel htmlFor={`description-${l}`}>{t("description", { language: LOCALE_NAMES[l] })}</FieldLabel>
              <Input
                id={`description-${l}`}
                name={`description-${l}`}
                lang={l}
                defaultValue={subscription?.description[l] ?? ""}
                maxLength={MAX_TITLE_LENGTH}
              />
            </Field>
          ))}
        </FieldGroup>
      </Section>

      <Section title={t("dates")} description={t(locked ? "datesLocked" : "datesHint")}>
        <FieldGroup>
          {!locked && plans.length > 1 && (
            <Field>
              <FieldLabel htmlFor="plan">{t("plan")}</FieldLabel>
              <NativeSelect id="plan" value={planId} onChange={(e) => setPlanId(e.target.value)}>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </NativeSelect>
              <FieldDescription>{t("planHint")}</FieldDescription>
            </Field>
          )}
          <fieldset key={planId} disabled={locked} className="space-y-1" {...invalidProps("dates", errorFor("dates"))}>
            <legend className="sr-only">{t("dates")}</legend>
            {(plan?.dates ?? [])
              .filter((d) => !locked || own.has(d.performanceId))
              .map((d) => (
                <label key={d.performanceId} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="date" value={d.performanceId} defaultChecked={own.has(d.performanceId)} className="size-4" />
                  <span className="min-w-52 tabular-nums">
                    {format.dateTime(d.startsAt, { dateStyle: "full", timeStyle: "short", timeZone })}
                  </span>
                  <span>{resolveText(d.eventTitle, defaultLocale, defaultLocale)}</span>
                  {d.draft && <span className="text-muted-foreground">{t("dateDraft")}</span>}
                </label>
              ))}
          </fieldset>
          <FieldError id={errorId("dates")}>{errorFor("dates")}</FieldError>
        </FieldGroup>
      </Section>

      <Section title={t("sale")} description={t("saleHint")}>
        <div className="grid gap-4 sm:grid-cols-2">
          {(["salesStartAt", "salesEndAt"] as const).map((field) => (
            <Field key={field} data-invalid={!!errorFor(field) || undefined}>
              <FieldLabel htmlFor={field}>{t(field)}</FieldLabel>
              <Input
                id={field}
                name={field}
                type="datetime-local"
                defaultValue={zonedInput(subscription?.[field] ?? null, timeZone)}
                {...invalidProps(field, errorFor(field))}
              />
              <FieldError id={errorId(field)}>{errorFor(field)}</FieldError>
            </Field>
          ))}
        </div>
      </Section>

      <Section title={t("rates")} description={t("ratesHint")}>
        <ul className="space-y-4">
          {rows.map(({ key, rate }) => (
            <RateFields
              key={key}
              prefix={`rate-${key}-`}
              rate={rate}
              zones={plan?.zones ?? []}
              errorFor={errorFor}
              ordered={ordered}
              defaultLocale={defaultLocale}
              onRemove={() => {
                setDirty(true);
                setRows((now) => now.filter((r) => r.key !== key));
              }}
            />
          ))}
        </ul>
        {rows.length < MAX_SUBSCRIPTION_RATES && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setDirty(true);
              setSaved(false);
              setRows((now) => [...now, { key: nextKey }]);
              setNextKey((n) => n + 1);
            }}
          >
            <PlusIcon />
            {t("rateAdd")}
          </Button>
        )}
      </Section>

      <div className="space-y-4">
        <FormError message={error} />
        <SaveBar
          pending={pending}
          status={saved && !error ? { ok: true, text: t("saved") } : null}
          label={subscription ? undefined : t("create")}
        />
      </div>
    </form>
  );
}
