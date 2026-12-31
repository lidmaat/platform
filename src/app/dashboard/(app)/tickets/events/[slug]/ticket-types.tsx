"use client";

import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ConfirmDialog, DataTable, FormDialog, IconButton, type Fail, type Run, useConfirm } from "@/components/dashboard/crud";
import { Section } from "@/components/dashboard/page-parts";
import { readZonePrices, ZonePriceFields } from "@/components/dashboard/zone-prices";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  entryText,
  MAX_FLEX_DATES,
  MAX_PERSONS,
  MAX_VISITS,
  PASS_SALES,
  PASS_SCANS,
  soldOn,
  TICKET_PRICINGS,
  TICKET_VISIBILITIES,
  type TicketPricing,
} from "@/core/events";
import { MAX_TITLE_LENGTH } from "@/core/constants";
import { resolveText } from "@/core/text";
import { orderLocales, LOCALE_NAMES, type Locale } from "@/core/locale";
import { centsToInput, parseEuros } from "@/core/money";
import { apiRequest } from "@/lib/api-client";
import { errorId, invalidProps, localizedFields, oneOf, useApiAction } from "@/lib/forms";
import { zonedInput, zonedInputTime } from "@/lib/zoned-input";
import type { EventZone, Performance, TicketType } from "@/modules/events";

/** Sold on all dates, on the chosen ones, as one ticket for the chosen ones together, or for so many of them as the buyer chooses. */
type DatesMode = "all" | "chosen" | "pass" | "flex";
const DATES_MODES: readonly DatesMode[] = ["all", "chosen", "pass", "flex"];

type Context = {
  eventId: string;
  /** The seating zones of the event's plans: per zone another price or not for sale. */
  zones: EventZone[];
  /** The event's dates, to choose on which ones it is sold. */
  performances: Pick<Performance, "id" | "startsAt" | "status" | "seatingPlanId">[];
  locales: readonly Locale[];
  defaultLocale: Locale;
  timeZone: string;
};

/** Reads the form and saves it as a new ticket type, or as changes to `ticketType`. */
async function save(
  ticketType: TicketType | undefined,
  context: Context,
  t: ReturnType<typeof useTranslations<"events.ticketTypes">>,
  form: FormData,
  run: Run,
  fail: Fail,
) {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const count = (name: string) => (text(name) ? Number(text(name)) : null);
  const pricing = oneOf(TICKET_PRICINGS, form.get("pricing")) ?? "fixed";
  const price = pricing === "fixed" ? parseEuros(text("price")) : null;
  if (pricing === "fixed" && (price === null || price < 1)) {
    fail(t("priceInvalid"), "price");
    return false;
  }
  const { zonePrices, invalid } = readZonePrices(form, context.zones, { current: ticketType?.zonePrices, free: pricing === "free" });
  if (invalid) {
    fail(t("priceInvalid"), invalid);
    return false;
  }
  const early = pricing === "fixed" && form.get("early") === "on";
  const earlyPriceCents = early ? parseEuros(text("earlyPrice")) : null;
  if (early && !earlyPriceCents) {
    fail(t("priceInvalid"), "earlyPrice");
    return false;
  }
  const earlyZonePrices: Record<string, number> = {};
  for (const z of early ? context.zones : []) {
    const typed = text(`early-zone-${z.key}`);
    const cents = parseEuros(typed);
    if (typed && !cents) {
      fail(t("priceInvalid"), `early-zone-${z.key}`);
      return false;
    }
    if (cents) earlyZonePrices[z.key] = cents;
  }
  const datesMode = oneOf(DATES_MODES, form.get("dates")) ?? "all";
  const passScan = datesMode === "pass" ? (oneOf(PASS_SCANS, form.get("passScan")) ?? "per_day") : null;
  const dates = form.getAll("date").map((d) => ({
    performanceId: String(d),
    entryFrom: text(`from-${String(d)}`) || null,
    entryUntil: text(`until-${String(d)}`) || null,
  }));
  const flexDates = datesMode === "flex" ? (count("flexDates") ?? 2) : null;
  if (flexDates !== null && dates.length < flexDates) {
    fail(t("flexDatesRequired", { count: flexDates }), "dates");
    return false;
  }
  if (datesMode !== "all" && dates.length < (passScan ? 2 : 1)) {
    fail(t(passScan ? "passDatesRequired" : "datesRequired"), "dates");
    return false;
  }
  const ordered = orderLocales(context);
  const body = {
    name: localizedFields(ordered, (l) => text(`name-${l}`)),
    description: localizedFields(ordered, (l) => text(`description-${l}`)),
    pricing,
    priceCents: price,
    zonePrices,
    visibility: oneOf(TICKET_VISIBILITIES, form.get("visibility")),
    minPerOrder: count("minPerOrder"),
    maxPerOrder: count("maxPerOrder"),
    maxPerPerformance: count("maxPerPerformance"),
    requiresAttendeeName: form.get("requiresAttendeeName") === "on",
    buyerCanRename: form.get("buyerCanRename") === "on",
    dates: datesMode === "all" ? null : dates,
    passScan,
    visits: passScan === "visits" ? count("visits") : null,
    flexDates,
    passSaleUntil: oneOf(PASS_SALES, form.get("passSaleUntil")) ?? ticketType?.passSaleUntil,
    reentry: form.get("reentry") === "on",
    persons: count("persons") ?? 1,
    earlyPriceCents,
    earlyZonePrices,
    earlyUntil: early ? zonedInputTime(text("earlyUntil"), context.timeZone) : null,
    earlyQuantity: early ? count("earlyQuantity") : null,
  };
  return run(() =>
    ticketType
      ? apiRequest("PATCH", "/ticket-types/{id}", { params: { id: ticketType.id }, body })
      : apiRequest("POST", "/events/{id}/ticket-types", { params: { id: context.eventId }, body }),
  );
}

/** With more dates than this (a day of time slots) the list says how many. */
const MAX_LISTED_DATES = 10;

const DATE = { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" } as const;

/** What most ticket types leave alone, folded away. Open when it has a value (`filled`), and as soon as something in it is wrong. */
function Group({ title, filled, error = false, children }: { title: string; filled: boolean; error?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (error) ref.current!.open = true;
  }, [error]);
  return (
    // The browser's own check (`required`, `min`) cannot show its message on a field that is folded away.
    <details ref={ref} open={filled} onInvalidCapture={() => (ref.current!.open = true)} className="group rounded-lg border">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-medium select-none hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDownIcon className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-4 px-3 pt-1 pb-4">{children}</div>
    </details>
  );
}

/** The fields of a ticket type; `ticketType` fills them in when editing. Remounted on every open, so its state starts afresh. */
function TicketTypeFields({
  ticketType,
  context,
  errorFor,
}: {
  ticketType?: TicketType;
  context: Context;
  errorFor: (field: string) => string | null;
}) {
  const t = useTranslations("events.ticketTypes");
  const { zones, performances, defaultLocale } = context;
  const format = useFormatter();
  const ordered = orderLocales(context);
  const [pricing, setPricing] = useState<TicketPricing>(ticketType?.pricing ?? "fixed");
  const [early, setEarly] = useState(ticketType?.earlyPriceCents != null);
  const [datesMode, setDatesMode] = useState<DatesMode>(
    ticketType?.passScan ? "pass" : ticketType?.flexDates ? "flex" : ticketType?.dates ? "chosen" : "all",
  );
  const [asksName, setAsksName] = useState(ticketType?.requiresAttendeeName ?? false);
  const [passScan, setPassScan] = useState(ticketType?.passScan ?? "per_day");
  const [dates, setDates] = useState(
    () => new Set(ticketType?.dates?.map((d) => d.performanceId) ?? (ticketType?.flexDates ? performances.map((p) => p.id) : [])),
  );
  const id = (field: string) => `tt-${ticketType?.id ?? "new"}-${field}`;
  const hasError = (...fields: string[]) => fields.some((field) => errorFor(field));

  return (
    <FieldGroup>
      <FieldSet>
        <FieldLegend variant="label">{t("name")}</FieldLegend>
        {ordered.map((l, i) => (
          <Field key={l} orientation="horizontal">
            <FieldLabel htmlFor={id(`name-${l}`)} className="w-24 shrink-0 font-normal">
              {LOCALE_NAMES[l]}
            </FieldLabel>
            <Input
              id={id(`name-${l}`)}
              name={`name-${l}`}
              lang={l}
              defaultValue={ticketType?.name[l] ?? ""}
              placeholder={i === 0 ? t("namePlaceholder") : undefined}
              required={i === 0}
              maxLength={MAX_TITLE_LENGTH}
              autoFocus={i === 0}
            />
          </Field>
        ))}
      </FieldSet>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={id("pricing")}>{t("pricing")}</FieldLabel>
          <NativeSelect
            id={id("pricing")}
            name="pricing"
            value={pricing}
            onChange={(e) => setPricing(oneOf(TICKET_PRICINGS, e.target.value) ?? "fixed")}
          >
            <option value="fixed">{t("pricings.fixed")}</option>
            <option value="free">{t("pricings.free")}</option>
          </NativeSelect>
        </Field>
        {pricing === "fixed" && (
          <Field data-invalid={!!errorFor("price") || undefined}>
            <FieldLabel htmlFor={id("price")}>{t("price")}</FieldLabel>
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground">€</span>
              <Input
                id={id("price")}
                name="price"
                inputMode="decimal"
                defaultValue={ticketType?.priceCents ? centsToInput(ticketType.priceCents) : ""}
                placeholder="12,50"
                required
                className="w-28"
                {...invalidProps(id("price"), errorFor("price"))}
              />
            </div>
            {errorFor("price") && <FieldError id={errorId(id("price"))}>{errorFor("price")}</FieldError>}
          </Field>
        )}
      </div>
      {zones.length > 0 && (
        <Group
          title={t("groups.zones")}
          filled={!!ticketType && zones.some((z) => z.key in ticketType.zonePrices)}
          error={hasError(...zones.map((z) => `zone-${z.key}`))}
        >
          <ZonePriceFields
            id={id}
            zones={zones}
            value={ticketType?.zonePrices}
            free={pricing === "free"}
            defaultLocale={defaultLocale}
            errorFor={errorFor}
          />
        </Group>
      )}
      {pricing === "fixed" && (
        <Group
          title={t("early")}
          filled={ticketType?.earlyPriceCents != null}
          error={hasError("earlyPrice", ...zones.map((z) => `early-zone-${z.key}`))}
        >
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" name="early" checked={early} onChange={(e) => setEarly(e.target.checked)} className="size-4" />
            {t("earlyUse")}
          </label>
          {early && (
            <>
              <FieldDescription>{t("earlyHint")}</FieldDescription>
              <div className="grid items-end gap-4 sm:grid-cols-3">
                <Field data-invalid={!!errorFor("earlyPrice") || undefined}>
                  <FieldLabel htmlFor={id("earlyPrice")}>{t("price")}</FieldLabel>
                  <Input
                    id={id("earlyPrice")}
                    name="earlyPrice"
                    inputMode="decimal"
                    defaultValue={ticketType?.earlyPriceCents ? centsToInput(ticketType.earlyPriceCents) : ""}
                    placeholder="10,00"
                    required
                    {...invalidProps(id("earlyPrice"), errorFor("earlyPrice"))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={id("earlyUntil")}>{t("earlyUntil")}</FieldLabel>
                  <Input
                    id={id("earlyUntil")}
                    name="earlyUntil"
                    type="datetime-local"
                    defaultValue={zonedInput(ticketType?.earlyUntil ?? null, context.timeZone)}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={id("earlyQuantity")}>{t("earlyQuantity")}</FieldLabel>
                  <Input
                    id={id("earlyQuantity")}
                    name="earlyQuantity"
                    type="number"
                    min={1}
                    max={100000}
                    defaultValue={ticketType?.earlyQuantity ?? ""}
                  />
                </Field>
              </div>
              {zones.length > 0 && (
                <>
                  <FieldDescription>{t("earlyZonesHint")}</FieldDescription>
                  <div className="grid gap-4 sm:grid-cols-3">
                    {zones.map((z) => (
                      <Field key={z.key} data-invalid={!!errorFor(`early-zone-${z.key}`) || undefined}>
                        <FieldLabel htmlFor={id(`early-zone-${z.key}`)}>
                          {t("earlyZone", { zone: resolveText(z.name, defaultLocale, defaultLocale) || z.key })}
                        </FieldLabel>
                        <Input
                          id={id(`early-zone-${z.key}`)}
                          name={`early-zone-${z.key}`}
                          inputMode="decimal"
                          defaultValue={ticketType?.earlyZonePrices[z.key] ? centsToInput(ticketType.earlyZonePrices[z.key]!) : ""}
                          {...invalidProps(id(`early-zone-${z.key}`), errorFor(`early-zone-${z.key}`))}
                        />
                        {errorFor(`early-zone-${z.key}`) && (
                          <FieldError id={errorId(id(`early-zone-${z.key}`))}>{errorFor(`early-zone-${z.key}`)}</FieldError>
                        )}
                      </Field>
                    ))}
                  </div>
                </>
              )}
              {errorFor("earlyPrice") && <FieldError id={errorId(id("earlyPrice"))}>{errorFor("earlyPrice")}</FieldError>}
            </>
          )}
        </Group>
      )}
      <Group
        title={t("groups.dates")}
        filled={!!ticketType && (!!ticketType.dates || !!ticketType.passScan || !!ticketType.flexDates || ticketType.persons > 1)}
        error={hasError("persons", "dates")}
      >
        {datesMode !== "pass" && datesMode !== "flex" && (
          <Field data-invalid={!!errorFor("persons") || undefined}>
            <FieldLabel htmlFor={id("persons")}>{t("persons")}</FieldLabel>
            <Input
              id={id("persons")}
              name="persons"
              type="number"
              min={1}
              max={MAX_PERSONS}
              defaultValue={ticketType?.persons ?? 1}
              className="w-28"
              {...invalidProps(id("persons"), errorFor("persons"))}
            />
            {errorFor("persons") && <FieldError id={errorId(id("persons"))}>{errorFor("persons")}</FieldError>}
            <FieldDescription>{t("personsHint")}</FieldDescription>
          </Field>
        )}
        {(performances.length > 0 || ticketType?.dates) && (
          <FieldSet>
            <Field data-invalid={!!errorFor("dates") || undefined}>
              <FieldLabel htmlFor={id("dates")}>{t("dates")}</FieldLabel>
              <NativeSelect
                id={id("dates")}
                name="dates"
                value={datesMode}
                onChange={(e) => setDatesMode(oneOf(DATES_MODES, e.target.value) ?? "all")}
                {...invalidProps(id("dates"), errorFor("dates"))}
              >
                <option value="all">{t("datesAll")}</option>
                <option value="chosen">{t("datesChosen")}</option>
                <option value="pass">{t("datesPass")}</option>
                <option value="flex">{t("datesFlex")}</option>
              </NativeSelect>
              {errorFor("dates") && <FieldError id={errorId(id("dates"))}>{errorFor("dates")}</FieldError>}
            </Field>
            {datesMode === "flex" && (
              <>
                <FieldDescription>{t("flexHint")}</FieldDescription>
                <Field data-invalid={!!errorFor("persons") || undefined}>
                  <FieldLabel htmlFor={id("flexDates")}>{t("flexDates")}</FieldLabel>
                  <Input
                    id={id("flexDates")}
                    name="flexDates"
                    type="number"
                    min={2}
                    max={MAX_FLEX_DATES}
                    defaultValue={ticketType?.flexDates ?? 3}
                    required
                    className="w-28"
                    {...invalidProps(id("flexDates"), errorFor("persons"))}
                  />
                  {errorFor("persons") && <FieldError id={errorId(id("flexDates"))}>{errorFor("persons")}</FieldError>}
                </Field>
              </>
            )}
            {datesMode === "pass" && (
              <>
                <FieldDescription>{t(passScan === "visits" ? "visitsHint" : "passHint")}</FieldDescription>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor={id("passScan")}>{t("passScan")}</FieldLabel>
                    <NativeSelect
                      id={id("passScan")}
                      name="passScan"
                      value={passScan}
                      onChange={(e) => setPassScan(oneOf(PASS_SCANS, e.target.value) ?? "per_day")}
                    >
                      {PASS_SCANS.map((s) => (
                        <option key={s} value={s}>
                          {t(`passScans.${s}`)}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={id("passSaleUntil")}>{t("passSaleUntil")}</FieldLabel>
                    <NativeSelect id={id("passSaleUntil")} name="passSaleUntil" defaultValue={ticketType?.passSaleUntil ?? "first_date"}>
                      {PASS_SALES.map((s) => (
                        <option key={s} value={s}>
                          {t(`passSales.${s}`)}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                  {passScan === "visits" && (
                    <Field data-invalid={!!errorFor("persons") || undefined}>
                      <FieldLabel htmlFor={id("visits")}>{t("visits")}</FieldLabel>
                      <Input
                        id={id("visits")}
                        name="visits"
                        type="number"
                        min={2}
                        max={MAX_VISITS}
                        defaultValue={ticketType?.visits ?? 10}
                        required
                        className="w-28"
                        {...invalidProps(id("visits"), errorFor("persons"))}
                      />
                      {errorFor("persons") && <FieldError id={errorId(id("visits"))}>{errorFor("persons")}</FieldError>}
                    </Field>
                  )}
                </div>
              </>
            )}
            {datesMode !== "all" && performances.length > 3 && (
              <span className="flex gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setDates(new Set(performances.map((p) => p.id)))}>
                  {t("datesSelectAll")}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => setDates(new Set())}>
                  {t("datesSelectNone")}
                </Button>
              </span>
            )}
            {datesMode !== "all" && (
              <>
                <FieldDescription>{t("datesHint")}</FieldDescription>
                {performances
                  .filter((p) => p.status !== "cancelled" || dates.has(p.id))
                  .map((p) => {
                    const day = format.dateTime(p.startsAt, DATE);
                    const current = ticketType?.dates?.find((d) => d.performanceId === p.id);
                    // A pass has no numbered seats, nor a flex pass.
                    const numbered = datesMode !== "chosen" && p.seatingPlanId !== null;
                    const chosen = dates.has(p.id) && !numbered;
                    return (
                      <div key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                        <label className="flex min-w-44 items-center gap-2">
                          <input
                            type="checkbox"
                            name="date"
                            value={p.id}
                            checked={chosen}
                            disabled={numbered}
                            onChange={(e) => {
                              const next = new Set(dates);
                              if (e.target.checked) next.add(p.id);
                              else next.delete(p.id);
                              setDates(next);
                            }}
                            className="size-4"
                          />
                          {day}
                          {numbered && <span className="text-muted-foreground">{t("dateNumbered")}</span>}
                        </label>
                        {chosen && (
                          <span className="flex items-center gap-2">
                            <Input
                              type="time"
                              name={`from-${p.id}`}
                              aria-label={t("entryFrom", { date: day })}
                              defaultValue={current?.entryFrom ?? ""}
                              className="w-28"
                            />
                            –
                            <Input
                              type="time"
                              name={`until-${p.id}`}
                              aria-label={t("entryUntil", { date: day })}
                              defaultValue={current?.entryUntil ?? ""}
                              className="w-28"
                            />
                          </span>
                        )}
                      </div>
                    );
                  })}
              </>
            )}
          </FieldSet>
        )}
      </Group>
      <Group
        title={t("groups.limits")}
        filled={!!(ticketType?.minPerOrder ?? ticketType?.maxPerOrder ?? ticketType?.maxPerPerformance)}
        error={hasError("minPerOrder", "maxPerOrder", "maxPerPerformance")}
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <Field>
            <FieldLabel htmlFor={id("minPerOrder")}>{t("minPerOrder")}</FieldLabel>
            <Input
              id={id("minPerOrder")}
              name="minPerOrder"
              type="number"
              min={1}
              max={1000}
              defaultValue={ticketType?.minPerOrder ?? ""}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={id("maxPerOrder")}>{t("maxPerOrder")}</FieldLabel>
            <Input
              id={id("maxPerOrder")}
              name="maxPerOrder"
              type="number"
              min={1}
              max={1000}
              defaultValue={ticketType?.maxPerOrder ?? ""}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={id("maxPerPerformance")}>{t("maxPerPerformance")}</FieldLabel>
            <Input
              id={id("maxPerPerformance")}
              name="maxPerPerformance"
              type="number"
              min={1}
              max={100000}
              defaultValue={ticketType?.maxPerPerformance ?? ""}
            />
          </Field>
        </div>
        <FieldDescription>{t("limitsHint")}</FieldDescription>
      </Group>
      <Group
        title={t("groups.door")}
        filled={!!ticketType && (ticketType.visibility !== "public" || ticketType.requiresAttendeeName || ticketType.reentry)}
      >
        <Field>
          <FieldLabel htmlFor={id("visibility")}>{t("visibility")}</FieldLabel>
          <NativeSelect id={id("visibility")} name="visibility" defaultValue={ticketType?.visibility ?? "public"}>
            {TICKET_VISIBILITIES.map((v) => (
              <option key={v} value={v}>
                {t(`visibilities.${v}`)}
              </option>
            ))}
          </NativeSelect>
          <FieldDescription>{t("visibilityHint")}</FieldDescription>
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="requiresAttendeeName" checked={asksName} onChange={(e) => setAsksName(e.target.checked)} />
          {t("requiresAttendeeName")}
        </label>
        {asksName && (
          <label className="flex items-start gap-2 pl-6 text-sm">
            <input type="checkbox" name="buyerCanRename" defaultChecked={ticketType?.buyerCanRename ?? false} className="mt-0.5 size-4" />
            <span>
              {t("buyerCanRename")}
              <span className="block text-muted-foreground">{t("buyerCanRenameHint")}</span>
            </span>
          </label>
        )}
        {/* A pass that is scanned once is swapped for a wristband: nothing to scan again. */}
        {!(datesMode === "pass" && passScan === "once") && (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="reentry" defaultChecked={ticketType?.reentry ?? false} className="mt-0.5 size-4" />
            <span>
              {t("reentry")}
              <span className="block text-muted-foreground">{t("reentryHint")}</span>
            </span>
          </label>
        )}
      </Group>
      <Group title={t("description")} filled={ordered.some((l) => ticketType?.description[l])}>
        <FieldDescription>{t("descriptionHint")}</FieldDescription>
        {ordered.map((l) => (
          <Field key={l} orientation="horizontal">
            <FieldLabel htmlFor={id(`description-${l}`)} className="w-24 shrink-0 font-normal">
              {LOCALE_NAMES[l]}
            </FieldLabel>
            <Input
              id={id(`description-${l}`)}
              name={`description-${l}`}
              lang={l}
              defaultValue={ticketType?.description[l] ?? ""}
              maxLength={MAX_TITLE_LENGTH}
            />
          </Field>
        ))}
      </Group>
    </FieldGroup>
  );
}

export function TicketTypeList({
  eventId,
  isDraft,
  ticketTypes,
  performances,
  zones,
  locales,
  defaultLocale,
  timeZone,
  currency,
}: {
  eventId: string;
  isDraft: boolean;
  ticketTypes: TicketType[];
  currency: string;
} & Omit<Context, "eventId">) {
  const t = useTranslations("events.ticketTypes");
  const tEntry = useTranslations("public.entry");
  const format = useFormatter();
  const context: Context = { eventId, performances, zones, locales, defaultLocale, timeZone };
  const reorder = useApiAction();
  const remove = useConfirm((tt: TicketType) => apiRequest("DELETE", "/ticket-types/{id}", { params: { id: tt.id } }));
  // The ticket type stays set while the dialog closes, so its fields do not empty out on the way.
  const [editing, setEditing] = useState<TicketType>();
  const [editOpen, setEditOpen] = useState(false);
  const focusAfterDelete = useRef<HTMLDivElement>(null);
  const name = (tt: TicketType) => resolveText(tt.name, defaultLocale, defaultLocale);
  const money = (cents: number) => format.number(cents / 100, { style: "currency", currency });
  /** "Balkon € 9,00 · Rolstoel: niet te koop", for the zones the plans still have. */
  const zoneText = (tt: TicketType) =>
    zones
      .filter((z) => z.key in tt.zonePrices)
      .map((z) => {
        const price = tt.zonePrices[z.key] ?? null;
        const zone = resolveText(z.name, defaultLocale, defaultLocale) || z.key;
        return price === null ? t("zoneUnavailableShort", { zone }) : t("zonePriceShort", { zone, price: money(price) });
      })
      .join(" · ");

  /** "za 23 jan. 12:00 (toegang van 18:00 tot 02:00)" per chosen date; null when sold on all. */
  const dateText = (tt: TicketType) =>
    tt.dates &&
    (tt.dates.length > MAX_LISTED_DATES
      ? t("datesCount", { count: tt.dates.length })
      : performances
          .filter((p) => soldOn(tt, p.id))
          .map((p) => {
            const entry = entryText(
              tt.dates!.find((d) => d.performanceId === p.id)!,
              tEntry,
            );
            return `${format.dateTime(p.startsAt, DATE)}${entry ? ` (${entry})` : ""}`;
          })
          .join(", ") || t("datesNone"));

  function move(index: number, by: -1 | 1) {
    const ids = ticketTypes.map((tt) => tt.id);
    const [a, b] = [ids[index], ids[index + by]];
    if (a === undefined || b === undefined) return;
    ids[index] = b;
    ids[index + by] = a;
    void reorder.run(() => apiRequest("PUT", "/events/{id}/ticket-types/order", { params: { id: eventId }, body: { ids } }));
  }

  const limits = (tt: TicketType) =>
    [
      tt.minPerOrder ? t("minShort", { count: tt.minPerOrder }) : null,
      tt.maxPerOrder ? t("maxShort", { count: tt.maxPerOrder }) : null,
      tt.maxPerPerformance ? t("perPerformanceShort", { count: tt.maxPerPerformance }) : null,
    ]
      .filter(Boolean)
      .join(" · ");

  /** "vroegboek € 10,00 tot 1 mrt. 00:00 voor de eerste 50" */
  const earlyOf = (tt: TicketType) =>
    tt.earlyPriceCents !== null &&
    t("earlyShort", {
      price: money(tt.earlyPriceCents),
      until: tt.earlyUntil
        ? format.dateTime(tt.earlyUntil, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone })
        : "none",
      count: tt.earlyQuantity === null ? "none" : String(tt.earlyQuantity),
    });

  const formProps = {
    className: "max-h-[90svh] overflow-y-auto",
    description: t("dialogDescription"),
    submitLabel: t("save"),
    fields: {
      early_price_invalid: "earlyPrice",
      persons_invalid: "persons",
      visits_invalid: "persons",
      flex_dates_invalid: "persons",
      ticket_type_persons_sold: "persons",
    },
  };

  return (
    <Section title={t("title")} description={t("sectionDescription")}>
      <div ref={focusAfterDelete} tabIndex={-1} className="space-y-4 outline-none">
        {reorder.error && (
          <Alert variant="destructive">
            <AlertDescription>{reorder.error}</AlertDescription>
          </Alert>
        )}
        <DataTable
          rows={ticketTypes}
          rowKey={(tt) => tt.id}
          caption={t("title")}
          empty={<p className="text-muted-foreground">{t("empty")}</p>}
          columns={[
            {
              head: t("name"),
              cell: (tt) => (
                <>
                  {name(tt)}
                  {tt.visibility === "box_office_only" && (
                    <Badge variant="outline" className="ml-2">
                      {t("boxOfficeBadge")}
                    </Badge>
                  )}
                  {tt.persons > 1 && (
                    <Badge variant="outline" className="ml-2">
                      {t("personsBadge", { count: tt.persons })}
                    </Badge>
                  )}
                  {(tt.passScan || tt.flexDates) && (
                    <Badge variant="outline" className="ml-2">
                      {tt.visits
                        ? t("visitsBadge", { count: tt.visits })
                        : tt.flexDates
                          ? t("flexBadge", { count: tt.flexDates })
                          : t("passBadge")}
                    </Badge>
                  )}
                </>
              ),
            },
            {
              head: t("price"),
              className: "w-28 text-right tabular-nums",
              cell: (tt) => (tt.priceCents === null ? t("free") : money(tt.priceCents)),
            },
            {
              head: t("details"),
              className: "whitespace-normal text-sm text-muted-foreground",
              cell: (tt) =>
                [
                  dateText(tt),
                  tt.passScan && t(`passScansShort.${tt.passScan}`),
                  earlyOf(tt),
                  zoneText(tt),
                  limits(tt),
                  tt.requiresAttendeeName ? t("nameRequiredShort") : null,
                  tt.reentry ? t("reentryShort") : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "–",
            },
            {
              head: <span className="sr-only">{t("actions")}</span>,
              className: "w-40 text-right",
              cell: (tt) => {
                const i = ticketTypes.indexOf(tt);
                return (
                  <div className="flex justify-end gap-1">
                    <IconButton
                      icon={<ArrowUpIcon />}
                      label={t("moveUp")}
                      subject={name(tt)}
                      pending={reorder.pending}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    />
                    <IconButton
                      icon={<ArrowDownIcon />}
                      label={t("moveDown")}
                      subject={name(tt)}
                      pending={reorder.pending}
                      disabled={i === ticketTypes.length - 1}
                      onClick={() => move(i, 1)}
                    />
                    <IconButton
                      icon={<PencilIcon />}
                      label={t("edit")}
                      subject={name(tt)}
                      onClick={() => {
                        setEditing(tt);
                        setEditOpen(true);
                      }}
                    />
                    {isDraft && <IconButton icon={<Trash2Icon />} label={t("delete")} subject={name(tt)} onClick={() => remove.ask(tt)} />}
                  </div>
                );
              },
            },
          ]}
        />
        <FormDialog
          {...formProps}
          trigger={
            <Button variant="outline">
              <PlusIcon />
              {t("add")}
            </Button>
          }
          title={t("createTitle")}
          onSubmit={(form, run, fail) => save(undefined, context, t, form, run, fail)}
        >
          {({ errorFor }) => <TicketTypeFields context={context} errorFor={errorFor} />}
        </FormDialog>
      </div>

      <FormDialog
        {...formProps}
        open={editOpen}
        onOpenChange={setEditOpen}
        title={t("editTitle")}
        onSubmit={(form, run, fail) => save(editing, context, t, form, run, fail)}
      >
        {({ errorFor }) => <TicketTypeFields ticketType={editing} context={context} errorFor={errorFor} />}
      </FormDialog>

      <ConfirmDialog
        {...remove.props}
        title={t("deleteTitle", { name: remove.target ? name(remove.target) : "" })}
        description={t("deleteDescription")}
        confirmLabel={t("delete")}
        returnFocus={focusAfterDelete}
      />
    </Section>
  );
}
