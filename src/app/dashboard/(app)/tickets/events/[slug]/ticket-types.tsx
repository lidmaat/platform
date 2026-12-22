"use client";

import { ArrowDownIcon, ArrowUpIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { ConfirmDialog, DataTable, FormDialog, IconButton, type Fail, type Run, useConfirm } from "@/components/dashboard/crud";
import { Section } from "@/components/dashboard/page-parts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { TICKET_PRICINGS, TICKET_VISIBILITIES, type TicketPricing, type ZonePrices } from "@/core/events";
import { MAX_TITLE_LENGTH } from "@/core/constants";
import { resolveText } from "@/core/text";
import { LOCALE_NAMES, type Locale } from "@/core/locale";
import { centsToInput, parseEuros } from "@/core/money";
import { apiRequest } from "@/lib/api-client";
import { errorId, invalidProps, localizedFields, oneOf, useApiAction } from "@/lib/forms";
import type { EventZone } from "@/modules/events";
import type { TicketType } from "@/modules/events";

type ZoneMode = "regular" | "other" | "unavailable";
const ZONE_MODES: readonly ZoneMode[] = ["regular", "other", "unavailable"];

const modesOf = (prices: ZonePrices = {}): Record<string, ZoneMode> =>
  Object.fromEntries(Object.entries(prices).map(([key, price]) => [key, price === null ? "unavailable" : "other"]));

type Context = {
  eventId: string;
  /** The seating zones of the event's plans: per zone another price or not for sale. */
  zones: EventZone[];
  locales: readonly Locale[];
  defaultLocale: Locale;
};

/** Default language first. */
const orderLocales = ({ locales, defaultLocale }: Context) => [defaultLocale, ...locales.filter((l) => l !== defaultLocale)];

/** Reads the form and saves it as a new ticket type, or as changes to `ticketType`. */
async function save(
  ticketType: TicketType | undefined,
  context: Context,
  t: ReturnType<typeof useTranslations>,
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
  // Exceptions for zones no plan has anymore stay as they were.
  const zonePrices: ZonePrices = Object.fromEntries(
    Object.entries(ticketType?.zonePrices ?? {}).filter(([key]) => !context.zones.some((z) => z.key === key)),
  );
  for (const z of context.zones) {
    const mode = oneOf(ZONE_MODES, form.get(`zone-mode-${z.key}`)) ?? "regular";
    if (mode === "unavailable") zonePrices[z.key] = null;
    if (mode === "other" && pricing === "fixed") {
      const zonePrice = parseEuros(text(`zone-${z.key}`));
      if (zonePrice === null || zonePrice < 1) {
        fail(t("priceInvalid"), `zone-${z.key}`);
        return false;
      }
      zonePrices[z.key] = zonePrice;
    }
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
  };
  return run(() =>
    ticketType
      ? apiRequest("PATCH", "/ticket-types/{id}", { params: { id: ticketType.id }, body })
      : apiRequest("POST", "/events/{id}/ticket-types", { params: { id: context.eventId }, body }),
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
  const { zones, defaultLocale } = context;
  const ordered = orderLocales(context);
  const [pricing, setPricing] = useState<TicketPricing>(ticketType?.pricing ?? "fixed");
  const [zoneModes, setZoneModes] = useState(() => modesOf(ticketType?.zonePrices));
  const id = (field: string) => `tt-${ticketType?.id ?? "new"}-${field}`;
  const zoneName = (z: EventZone) => resolveText(z.name, defaultLocale, defaultLocale) || z.key;
  const zoneInError = zones.find((z) => errorFor(`zone-${z.key}`));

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
        <FieldSet>
          <FieldLegend variant="label">{t("zones")}</FieldLegend>
          <FieldDescription>{t("zonesHint")}</FieldDescription>
          {zones.map((z) => {
            const mode = zoneModes[z.key] ?? "regular";
            const current = ticketType?.zonePrices[z.key];
            return (
              <Field key={z.key} orientation="horizontal" className="flex-wrap" data-invalid={!!errorFor(`zone-${z.key}`) || undefined}>
                <FieldLabel htmlFor={id(`zone-mode-${z.key}`)} className="w-36 shrink-0 font-normal">
                  <span className="size-3 shrink-0 rounded-full" style={{ background: z.color }} aria-hidden />
                  <span className="truncate">{zoneName(z)}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">{z.seatCount}</span>
                </FieldLabel>
                <NativeSelect
                  id={id(`zone-mode-${z.key}`)}
                  name={`zone-mode-${z.key}`}
                  value={pricing === "free" && mode === "other" ? "regular" : mode}
                  onChange={(e) => setZoneModes((m) => ({ ...m, [z.key]: oneOf(ZONE_MODES, e.target.value) ?? "regular" }))}
                >
                  <option value="regular">{pricing === "free" ? t("zoneFree") : t("zoneRegular")}</option>
                  {pricing === "fixed" && <option value="other">{t("zoneOther")}</option>}
                  <option value="unavailable">{t("zoneUnavailable")}</option>
                </NativeSelect>
                {pricing === "fixed" && mode === "other" && (
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">€</span>
                    <Input
                      name={`zone-${z.key}`}
                      inputMode="decimal"
                      aria-label={t("zonePrice", { zone: zoneName(z) })}
                      defaultValue={typeof current === "number" ? centsToInput(current) : ""}
                      placeholder="10,00"
                      required
                      className="w-24"
                      {...invalidProps(id("zones"), errorFor(`zone-${z.key}`))}
                    />
                  </div>
                )}
              </Field>
            );
          })}
          {zoneInError && <FieldError id={errorId(id("zones"))}>{errorFor(`zone-${zoneInError.key}`)}</FieldError>}
        </FieldSet>
      )}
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
      <div className="grid gap-4 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor={id("minPerOrder")}>{t("minPerOrder")}</FieldLabel>
          <Input id={id("minPerOrder")} name="minPerOrder" type="number" min={1} max={1000} defaultValue={ticketType?.minPerOrder ?? ""} />
        </Field>
        <Field>
          <FieldLabel htmlFor={id("maxPerOrder")}>{t("maxPerOrder")}</FieldLabel>
          <Input id={id("maxPerOrder")} name="maxPerOrder" type="number" min={1} max={1000} defaultValue={ticketType?.maxPerOrder ?? ""} />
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
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="requiresAttendeeName" defaultChecked={ticketType?.requiresAttendeeName ?? false} className="size-4" />
        {t("requiresAttendeeName")}
      </label>
      <FieldSet>
        <FieldLegend variant="label">{t("description")}</FieldLegend>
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
      </FieldSet>
    </FieldGroup>
  );
}

export function TicketTypeList({
  eventId,
  isDraft,
  ticketTypes,
  zones,
  locales,
  defaultLocale,
  currency,
}: {
  eventId: string;
  isDraft: boolean;
  ticketTypes: TicketType[];
  currency: string;
} & Omit<Context, "eventId">) {
  const t = useTranslations("events.ticketTypes");
  const format = useFormatter();
  const context: Context = { eventId, zones, locales, defaultLocale };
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

  const formProps = {
    className: "max-h-[90svh] overflow-y-auto",
    description: t("dialogDescription"),
    submitLabel: t("save"),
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
                [zoneText(tt), limits(tt), tt.requiresAttendeeName ? t("nameRequiredShort") : null].filter(Boolean).join(" · ") || "–",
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
                      disabled={reorder.pending || i === 0}
                      onClick={() => move(i, -1)}
                    />
                    <IconButton
                      icon={<ArrowDownIcon />}
                      label={t("moveDown")}
                      subject={name(tt)}
                      disabled={reorder.pending || i === ticketTypes.length - 1}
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
