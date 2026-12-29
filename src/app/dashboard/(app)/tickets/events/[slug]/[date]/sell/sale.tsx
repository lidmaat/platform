"use client";

import { ExternalLinkIcon, PlusIcon, XIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { type ChosenExtras, extraChoices, ExtraFields, extrasCents } from "@/components/common/extra-fields";
import { DiscountCodeField, DiscountLines, useOrderPrice } from "@/components/common/order-price";
import { SeatMap } from "@/components/seating/seat-map";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ROUTES } from "@/core/constants";
import { type Problem } from "@/core/errors";
import { chooseSeatType, familySeats, priceInZone, type SeatStatus } from "@/core/events";
import { type Locale } from "@/core/locale";
import { CURRENCY } from "@/core/money";
import { MAX_ATTENDEE_NAME_LENGTH } from "@/core/orders";
import { apiRequest } from "@/lib/api-client";
import { useProblemText, useRequestId } from "@/lib/forms";
import type { ExtraForSale } from "@/modules/events";
import { type Layout, listSeats } from "@/seating/layout";
import { BusyButton } from "@/components/common/busy-button";

// The box office's sale form (design doc 05 §7). The server decides again: a seat someone else took in the meantime
// answers seat_taken (the plan is read again), a single seat is a warning staff can go past.

type SaleType = {
  id: string;
  label: string;
  boxOfficeOnly: boolean;
  requiresAttendeeName: boolean;
  priceCents: number | null;
  zonePrices: Record<string, number | null>;
  /** A family ticket: for this many people. */
  persons: number;
  /** A card for so many visits: it takes no place. */
  visits?: number | null;
};
/** A flex pass: staff choose `flexDates` of its dates. */
type FlexType = Pick<SaleType, "id" | "label" | "priceCents" | "requiresAttendeeName"> & {
  flexDates: number;
  dates: { id: string; label: string }[];
};
type Sold = { id: string; number: string; status: "pending_payment" | "confirmed"; totalCents: number; orderPage: string };

/** As many tickets as one sale can have (see the API): someone typing 5000 does not get 5000 fields. */
const MAX_NAME_FIELDS = 200;

/** Free and blocked seats can be sold; blocking keeps seats back for exactly this. */
const pickable = (state: SeatStatus) => state === "available" || state === "blocked";

/** The sale and its result take each other's place: the focus goes along, or it is lost with the button that was pressed. */
const focusIt = (el: HTMLElement | null) => el?.focus();

export function BoxOfficeSale({
  performanceId,
  subscriptionId,
  seats,
  placesLeft,
  types,
  flexTypes = [],
  extras = [],
  locales,
  locale,
  fallback,
}: {
  performanceId?: string;
  /** Instead of a performance: seats on all dates of this subscription. */
  subscriptionId?: string;
  /** The plan and its seats; null for free places. */
  seats: { layout: Layout; planName: string; states: Record<string, SeatStatus> } | null;
  placesLeft: number | null;
  types: SaleType[];
  flexTypes?: FlexType[];
  extras?: ExtraForSale[];
  locales: readonly Locale[];
  locale: Locale;
  fallback: Locale;
}) {
  const t = useTranslations("boxOffice");
  const tMap = useTranslations("seatMap");
  const format = useFormatter();
  const router = useRouter();
  const problemText = useProblemText();
  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: CURRENCY });

  const seatInfo = useMemo(() => new Map(seats ? listSeats(seats.layout).map((s) => [s.key, s]) : []), [seats]);
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [places, setPlaces] = useState<Record<string, number>>({});
  // Each flex pass with its dates; `key` keeps its name field when another one goes.
  const [flexPasses, setFlexPasses] = useState<{ key: number; type: FlexType; performanceIds: string[] }[]>([]);
  const [chosenExtras, setChosenExtras] = useState<ChosenExtras>({});
  const [payment, setPayment] = useState<"cash" | "online">("cash");
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [singles, setSingles] = useState(false);
  const [sold, setSold] = useState<Sold | null>(null);
  // A new key per sale empties the buyer's fields.
  const [round, setRound] = useState(0);

  const typesFor = (zone: string | null) => types.filter((ty) => priceInZone(ty, zone) !== "unavailable");
  const priceOf = (typeId: string, zone: string | null) => {
    const ty = types.find((x) => x.id === typeId);
    const price = ty ? priceInZone(ty, zone) : "unavailable";
    return price === "unavailable" ? 0 : (price ?? 0);
  };
  const seatName = (key: string) => {
    const s = seatInfo.get(key);
    if (!s) return key;
    return s.groupKind === "table" ? tMap("tableSeat", { seat: s.label }) : tMap("rowSeat", { row: s.groupLabel, seat: s.label });
  };
  const zoneOf = (key: string) => seatInfo.get(key)?.zone ?? null;
  const personsOf = (typeId: string) => types.find((x) => x.id === typeId)?.persons ?? 1;
  const picks = [...picked];
  /** The ticket type of every picked seat when seat `i` gets this one: a family ticket takes other seats along. Null: not possible. */
  const choose = (i: number, typeId: string, now = picks) =>
    chooseSeatType(
      now.map(([, ticketTypeId]) => ({ performanceId: "", ticketTypeId })),
      i,
      typeId,
      types.map((ty) => ty.id),
      personsOf,
      (n, id) => {
        const price = priceInZone(
          types.find((ty) => ty.id === id)!,
          zoneOf(now[n]![0]),
        );
        return price === "unavailable" ? null : (price ?? 0);
      },
    );
  const bought = extraChoices(chosenExtras);
  const fullPrice =
    familySeats(
      picks.map(([key, typeId]) => ({
        performanceId: "",
        ticketTypeId: typeId,
        persons: personsOf(typeId),
        price: priceOf(typeId, zoneOf(key)),
      })),
    ).units.reduce((sum, u) => sum + u.unit, 0) +
    extrasCents(extras, chosenExtras) +
    flexPasses.reduce((sum, f) => sum + (f.type.priceCents ?? 0), 0) +
    Object.entries(places).reduce((sum, [typeId, n]) => sum + priceOf(typeId, null) * n, 0);
  const count = picked.size + flexPasses.length + Object.entries(places).reduce((sum, [typeId, n]) => sum + n * personsOf(typeId), 0);
  const chosen = {
    seats: [...picked].map(([seatKey, ticketTypeId]) => ({ seatKey, ticketTypeId })),
    places: Object.entries(places).map(([ticketTypeId, quantity]) => ({ ticketTypeId, quantity })),
    ...(subscriptionId
      ? {}
      : { extras: bought, flexPasses: flexPasses.map((f) => ({ ticketTypeId: f.type.id, performanceIds: f.performanceIds })) }),
  };
  const discount = useOrderPrice(count > 0 ? { performanceId, subscriptionId, ...chosen } : null, null, (body) =>
    apiRequest("POST", "/box-office/price", { body }),
  );
  const total = count > 0 ? (discount.price?.totalCents ?? fullPrice) : 0;
  // A name is only needed to write to someone or to let them pay later; cash at the door can do without.
  const needsName = email.trim() !== "" || (payment === "online" && total > 0);

  /** A name per ticket, for the ticket types that ask for it. */
  const nameFields = [
    ...[...picked].map(([key, typeId]) => ({ field: `name-${key}`, typeId, label: seatName(key), count: 1 })),
    ...Object.entries(places).map(([typeId, n]) => ({
      field: `name-${typeId}`,
      typeId,
      label: types.find((ty) => ty.id === typeId)?.label ?? "",
      count: n * personsOf(typeId),
    })),
  ].filter((f) => f.count > 0 && types.find((ty) => ty.id === f.typeId)?.requiresAttendeeName);

  function toggle(key: string) {
    setError(null);
    setSingles(false);
    setPicked((now) => {
      const next = new Map(now);
      if (next.has(key)) {
        // Out of a family ticket: its other seats go back to a ticket type of their own.
        const seatsNow = [...now];
        const single = typesFor(zoneOf(key)).find((ty) => ty.persons === 1);
        const without =
          personsOf(now.get(key)!) > 1 &&
          single &&
          choose(
            seatsNow.findIndex(([k]) => k === key),
            single.id,
            seatsNow,
          );
        if (without) seatsNow.forEach(([k], n) => next.set(k, without[n]!));
        next.delete(key);
      } else {
        // Start from a ticket type everyone can buy, the box office's own ones after that.
        const options = typesFor(seatInfo.get(key)?.zone ?? null);
        const first = options.find((ty) => !ty.boxOfficeOnly && ty.persons === 1) ?? options.find((ty) => ty.persons === 1) ?? options[0];
        if (first) next.set(key, first.id);
      }
      return next;
    });
  }

  const attempt = useRequestId();
  async function submit(form: FormData, allowSingles: boolean) {
    if (discount.unapplied) {
      discount.apply();
      setError(t("codeApplied"));
      return;
    }
    setPending(true);
    setError(null);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const sale = {
      seats: [...picked].map(([seatKey, ticketTypeId]) => ({ seatKey, ticketTypeId, attendeeName: text(`name-${seatKey}`) })),
      buyer: { firstName: text("firstName"), lastName: text("lastName"), email: text("email") || null, phone: text("phone") || null },
      locale: (text("locale") || locale) as Locale,
      payment: total > 0 ? payment : ("cash" as const),
      discountCode: discount.code,
      expectedTotalCents: total,
    };
    const forPerformance = () => ({
      ...sale,
      performanceId: performanceId!,
      places: Object.entries(places)
        .filter(([, quantity]) => quantity > 0)
        .map(([ticketTypeId, quantity]) => ({
          ticketTypeId,
          quantity,
          attendeeNames: form.getAll(`name-${ticketTypeId}`).map((n) => String(n).trim()),
        })),
      flexPasses: flexPasses.map((f) => ({
        ticketTypeId: f.type.id,
        performanceIds: f.performanceIds,
        attendeeName: text(`name-flex-${f.key}`),
      })),
      extras: bought,
      allowSingles,
    });
    const body = subscriptionId ? { ...sale, subscriptionId } : forPerformance();
    // The same sale sent again (its answer got lost) keeps its id, so it is made once.
    const requestId = attempt.of(body);
    const result =
      "subscriptionId" in body
        ? await apiRequest("POST", "/box-office/subscriptions", { body: { ...body, requestId } })
        : await apiRequest("POST", "/box-office/orders", { body: { ...body, requestId } });
    setPending(false);
    if (!result.ok) {
      const problem: Problem = result.problem;
      // The sale it made is cancelled or ran out since: the next try is a new sale.
      if (problem.code === "order_not_payable") attempt.renew();
      if (problem.code === "single_seat") setSingles(true);
      else setError(problemText(problem));
      if (problem.code === "price_changed" || problem.code === "discount_code_rejected") discount.refresh();
      // An early price that ended, or an extra that sold out: the page has the new ones.
      if (problem.code === "price_changed" || problem.code === "extra_not_available") router.refresh();
      // Someone else was faster: show the plan as it is now, without the seats that went (the map no longer lets go of them).
      if (problem.code === "seat_taken") {
        const gone = new Set(problem.errors?.map((e) => e.path));
        setPicked((now) => new Map([...now].filter(([key]) => !gone.has(key))));
        router.refresh();
      }
      return;
    }
    attempt.renew();
    setSold(result.data);
    setSingles(false);
    router.refresh();
  }

  function startOver() {
    setSold(null);
    setPicked(new Map());
    setPlaces({});
    setFlexPasses([]);
    setChosenExtras({});
    setPayment("cash");
    setEmail("");
    discount.clear();
    setRound((n) => n + 1);
  }

  if (sold) {
    return (
      <div ref={focusIt} tabIndex={-1} className="max-w-xl space-y-4 outline-none">
        <Alert role="status">
          <AlertTitle>{t(sold.status === "confirmed" ? "soldTitle" : "waitingTitle", { number: sold.number })}</AlertTitle>
          <AlertDescription>
            {t(sold.status === "confirmed" ? "soldBody" : "waitingBody", { total: euros(sold.totalCents) })}
          </AlertDescription>
        </Alert>
        <div className="flex flex-wrap gap-3">
          <a href={sold.orderPage} target="_blank" rel="noopener" className={buttonVariants()}>
            <ExternalLinkIcon />
            {t(sold.status === "confirmed" ? "showTickets" : "showPayment")}
          </a>
          <Link href={ROUTES.adminOrder(sold.id)} className={buttonVariants({ variant: "outline" })}>
            {t("viewOrder")}
          </Link>
          <Button type="button" variant="outline" onClick={startOver}>
            <PlusIcon />
            {t("newSale")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form
      key={round}
      ref={round > 0 ? focusIt : undefined}
      tabIndex={-1}
      className="grid gap-6 outline-none lg:grid-cols-[minmax(0,1fr)_22rem]"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(new FormData(e.currentTarget), false);
      }}
    >
      <div className="space-y-4">
        {seats ? (
          <SeatMap
            layout={seats.layout}
            locale={locale}
            fallback={fallback}
            title={seats.planName}
            states={seats.states}
            selected={new Set(picked.keys())}
            onSeatClick={toggle}
            pickable={pickable}
            className="min-h-[24rem]"
          />
        ) : (
          <fieldset className="space-y-3 rounded-xl border p-4">
            <legend className="px-1 text-sm font-medium">
              {placesLeft === null ? t("placesUnlimited") : t("places", { count: placesLeft })}
            </legend>
            {typesFor(null).map((ty) => (
              <div key={ty.id} className="flex items-center justify-between gap-3">
                <label htmlFor={`places-${ty.id}`} className="text-sm">
                  {ty.label} <span className="text-muted-foreground">· {euros(priceOf(ty.id, null))}</span>
                </label>
                <Input
                  id={`places-${ty.id}`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={ty.visits ? undefined : (placesLeft ?? undefined)}
                  value={places[ty.id] ?? 0}
                  onChange={(e) => setPlaces((now) => ({ ...now, [ty.id]: Math.max(0, Math.floor(Number(e.target.value) || 0)) }))}
                  className="w-24 text-right"
                />
              </div>
            ))}
          </fieldset>
        )}
        {flexTypes.map((type) => (
          <FlexField
            key={type.id}
            type={type}
            price={euros(type.priceCents ?? 0)}
            onAdd={(performanceIds) => setFlexPasses((now) => [...now, { key: (now.at(-1)?.key ?? 0) + 1, type, performanceIds }])}
          />
        ))}
      </div>

      <aside className="space-y-5" aria-label={t("panel")}>
        {seats && (
          <section className="space-y-2">
            <h2 className="text-sm font-medium">{picked.size ? t("pickedSeats", { count: picked.size }) : t("pickHint")}</h2>
            <ul className="space-y-2">
              {picks.map(([key, typeId], i) => {
                const zone = seatInfo.get(key)?.zone ?? null;
                return (
                  <li key={key} className="flex items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1">{seatName(key)}</span>
                    <NativeSelect
                      aria-label={t("typeOf", { seat: seatName(key) })}
                      value={typeId}
                      onChange={(e) => {
                        const next = choose(i, e.target.value);
                        if (next) setPicked(new Map(picks.map(([k], n) => [k, next[n]!])));
                      }}
                    >
                      {typesFor(zone).map((ty) => (
                        <option key={ty.id} value={ty.id} disabled={ty.persons > 1 && ty.id !== typeId && !choose(i, ty.id)}>
                          {ty.label} · {euros(priceOf(ty.id, zone))}
                        </option>
                      ))}
                    </NativeSelect>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {flexPasses.length > 0 && (
          <ul aria-label={t("flexPasses")} className="space-y-2 text-sm">
            {flexPasses.map((f) => {
              const dates = f.type.dates.filter((d) => f.performanceIds.includes(d.id)).map((d) => d.label);
              return (
                <li key={f.key} className="space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <span>
                      {f.type.label}
                      <span className="block text-muted-foreground">{format.list(dates)}</span>
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("flexRemove", { pass: `${f.type.label} (${format.list(dates)})` })}
                      onClick={() => setFlexPasses((now) => now.filter((x) => x.key !== f.key))}
                    >
                      <XIcon />
                    </Button>
                  </div>
                  {f.type.requiresAttendeeName && (
                    <Input
                      name={`name-flex-${f.key}`}
                      aria-label={t("ticketNameOf", { ticket: f.type.label })}
                      placeholder={t("ticketNameOf", { ticket: f.type.label })}
                      maxLength={MAX_ATTENDEE_NAME_LENGTH}
                      autoComplete="off"
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {extras.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-sm font-medium">{t("extras")}</h2>
            <ExtraFields
              extras={extras}
              chosen={chosenExtras}
              onChange={setChosenExtras}
              fallback={fallback}
              texts={{ left: (n) => t("extraLeft", { count: n }), soldOut: t("extraLeft", { count: 0 }), free: euros(0) }}
            />
          </section>
        )}

        <FieldGroup>
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="firstName">{t("firstName")}</FieldLabel>
              <Input id="firstName" name="firstName" required={needsName} maxLength={80} autoComplete="off" />
            </Field>
            <Field>
              <FieldLabel htmlFor="lastName">{t("lastName")}</FieldLabel>
              <Input id="lastName" name="lastName" required={needsName} maxLength={80} autoComplete="off" />
            </Field>
          </div>
          {!needsName && <p className="text-sm text-muted-foreground">{t("nameOptional")}</p>}
          <Field>
            <FieldLabel htmlFor="email">{t("email")}</FieldLabel>
            <Input
              id="email"
              name="email"
              type="email"
              maxLength={254}
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="phone">{t("phone")}</FieldLabel>
            <Input id="phone" name="phone" type="tel" maxLength={30} autoComplete="off" />
          </Field>
          {locales.length > 1 && (
            <Field>
              <FieldLabel htmlFor="locale">{t("language")}</FieldLabel>
              <NativeSelect id="locale" name="locale" defaultValue={locale}>
                {locales.map((l) => (
                  <option key={l} value={l}>
                    {l.toUpperCase()}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}
        </FieldGroup>

        {nameFields.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">{t("ticketNames")}</legend>
            <p className="text-sm text-muted-foreground">{t("ticketNamesHint")}</p>
            {nameFields.flatMap((f) =>
              Array.from({ length: Math.min(f.count, MAX_NAME_FIELDS) }, (_, i) => {
                const label = f.count > 1 ? `${f.label} ${i + 1}` : f.label;
                return (
                  <Input
                    key={`${f.field}-${i}`}
                    name={f.field}
                    aria-label={t("ticketNameOf", { ticket: label })}
                    placeholder={label}
                    maxLength={MAX_ATTENDEE_NAME_LENGTH}
                    autoComplete="off"
                  />
                );
              }),
            )}
          </fieldset>
        )}

        {total > 0 && (
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">{t("payment")}</legend>
            {(["cash", "online"] as const).map((p) => (
              <label key={p} className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="payment"
                  value={p}
                  checked={payment === p}
                  onChange={() => setPayment(p)}
                  className="mt-0.5 size-4"
                />
                <span>
                  {t(`payments.${p}`)}
                  <span className="block text-muted-foreground">{t(`paymentsHint.${p}`)}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}

        <DiscountCodeField state={discount} />
        <DiscountLines discounts={count > 0 ? (discount.price?.discounts ?? []) : []} fallback={fallback} />
        <div className="flex items-center justify-between border-t pt-4 font-semibold">
          <span>{t("total", { count })}</span>
          <span className="tabular-nums">{euros(total)}</span>
        </div>

        {error && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {singles ? (
          <Alert role="alert">
            <AlertTitle>{t("singlesTitle")}</AlertTitle>
            <AlertDescription className="space-y-3">
              <p>{t("singlesBody")}</p>
              <BusyButton
                ref={focusIt}
                type="button"
                variant="outline"
                pending={pending}
                onClick={(e) => {
                  const form = e.currentTarget.closest("form");
                  if (form?.reportValidity()) void submit(new FormData(form), true);
                }}
              >
                {t("sellAnyway")}
              </BusyButton>
            </AlertDescription>
          </Alert>
        ) : (
          <BusyButton type="submit" className="w-full" pending={pending || discount.pending} disabled={count === 0}>
            {count === 0
              ? t("sellNone")
              : total === 0
                ? t("sellFree")
                : payment === "cash"
                  ? t("sellCash", { total: euros(total) })
                  : t("sellApp", { total: euros(total) })}
          </BusyButton>
        )}
      </aside>
    </form>
  );
}

/** Choosing the dates of one flex pass; adding it starts the next one afresh. */
function FlexField({ type, price, onAdd }: { type: FlexType; price: string; onAdd: (performanceIds: string[]) => void }) {
  const t = useTranslations("boxOffice");
  const [dates, setDates] = useState<string[]>([]);
  const enough = dates.length === type.flexDates;
  return (
    <fieldset className="space-y-3 rounded-xl border p-4">
      <legend className="px-1 text-sm font-medium">
        {type.label} <span className="text-muted-foreground">· {price}</span>
      </legend>
      <p className="text-sm">{t("flexChoose", { count: type.flexDates })}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {type.dates.map((d) => (
          <label key={d.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={dates.includes(d.id)}
              disabled={enough && !dates.includes(d.id)}
              onChange={(e) => setDates(e.target.checked ? [...dates, d.id] : dates.filter((x) => x !== d.id))}
            />
            {d.label}
          </label>
        ))}
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!enough}
        onClick={() => {
          onAdd(dates);
          setDates([]);
        }}
      >
        {t("flexAdd")}
      </Button>
    </fieldset>
  );
}
