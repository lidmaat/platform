"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import {
  type Cart,
  type CartPlace,
  type CartSeat,
  CartTimer,
  checkoutOf,
  flexText,
  seatsIn,
  ticketCount,
  useBasketEnd,
  endOf,
} from "@/components/public/cart-summary";
import { type ChosenExtras, extraChoices, ExtraFields, extrasCents } from "@/components/common/extra-fields";
import { DiscountCodeField, DiscountLines, useOrderPrice } from "@/components/common/order-price";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldSet, FieldLegend } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { ROUTES } from "@/core/constants";
import { chooseSeatType, earlyText, entryText, familySeats, passText, priceInZone } from "@/core/events";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/core/locale";
import { MAX_ATTENDEE_NAME_LENGTH } from "@/core/orders";
import { resolveText } from "@/core/text";
import { errorField, errorId, type ErrorFields, invalidProps, LEAVING, submitHandler, useProblemText, useSubmit } from "@/lib/forms";
import { apiRequest } from "@/lib/api-client";
import { type CheckoutDraft, clearDraft, readDraft, restoreExtras, restoreNames, restoreRates, saveDraft } from "@/lib/checkout-draft";
import type { CheckoutTicketType, ExtraForSale } from "@/modules/events";
import { BusyButton } from "@/components/common/busy-button";

// The last step before paying (design doc 05 §3, step 5–6): which ticket type for each seat, who the
// buyer is, and the order is placed. The server owns the basket and works the prices out again;
// this shows the same sum so the buyer is not surprised. The basket's timer keeps running.

const BUYER_FIELDS = ["firstName", "lastName", "email", "emailRepeat", "phone"] as const;

/** What is typed in the form: who the buyer is, and the names on the tickets. */
function typedIn(form: HTMLFormElement): Pick<CheckoutDraft, "buyer" | "names"> {
  const data = new FormData(form);
  return {
    buyer: Object.fromEntries(BUYER_FIELDS.map((k) => [k, String(data.get(k) ?? "")])),
    names: [...form.querySelectorAll<HTMLInputElement>('input[name^="name-"]')].map((input) => [input.id, input.value]),
  };
}

/** The form field of a body field the API refuses. */
const API_FIELDS: ErrorFields = {
  "buyer.firstName": "firstName",
  "buyer.lastName": "lastName",
  "buyer.email": "email",
  "buyer.phone": "phone",
  termsAccepted: "terms",
};

const seatKey = (s: CartSeat) => `${s.performanceSlug}/${s.seatKey}`;

export function CheckoutForm({
  slug,
  subscription = false,
  ticketTypes,
  extras = [],
  fallback,
  timeZone,
  links,
}: {
  /** Of the event, or of the subscription. */
  slug: string;
  subscription?: boolean;
  ticketTypes: CheckoutTicketType[];
  extras?: ExtraForSale[];
  fallback: Locale;
  timeZone: string;
  /** The organization's terms of sale and privacy statement, when it has them. */
  links: { termsUrl: string | null; privacyUrl: string | null };
}) {
  const t = useTranslations("public.checkout");
  const tCart = useTranslations("public.cart");
  const tMap = useTranslations("seatMap");
  const tCommon = useTranslations("common");
  const tPublic = useTranslations("public");
  const tEntry = useTranslations("public.entry");
  const tEarly = useTranslations("public.early");
  const format = useFormatter();
  const localeName = useLocale();
  const locale = isLocale(localeName) ? localeName : DEFAULT_LOCALE;
  const router = useRouter();
  const problemText = useProblemText();
  const { pending, error, submit } = useSubmit();
  // An error that belongs to one field: shown under it, and the field gets the focus.
  const [invalid, setInvalid] = useState<{ field: string; text: string } | null>(null);
  const errorFor = (field: string) => (invalid?.field === field ? invalid.text : null);
  const showAt = (field: string, text: string) => {
    setInvalid({ field, text });
    document.getElementById(field)?.focus();
  };
  const page = subscription ? ROUTES.publicSubscription(slug) : ROUTES.publicEvent(slug);
  // `undefined`: still asking the server; `null`: nothing to order.
  const [cart, setCart] = useState<Cart | null | undefined>(undefined);
  // Why the basket could not be read (offline, a server error): not the same as an empty basket,
  // whose seats would then look lost while they are still held.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  // The ticket type chosen per seat; a seat that is not in here has the one it came with.
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [chosenExtras, setChosenExtras] = useState<ChosenExtras>({});
  // What was filled in before a reload, or before the time ran out.
  const [draft, setDraft] = useState<Pick<CheckoutDraft, "buyer" | "names">>({ buyer: {}, names: [] });

  /** The price of this seat with the chosen type; null when that type does not sell there or on that date. */
  const priceOf = (s: CartSeat, typeId: string): number | null => {
    const type = ticketTypes.find((x) => x.id === typeId);
    const sold = type && (!type.dates || type.dates.some((d) => d.performanceSlug === s.performanceSlug));
    const price = sold ? priceInZone(type, s.zoneKey) : "unavailable";
    return price === "unavailable" ? null : (price ?? 0);
  };

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void apiRequest("GET", "/cart").then((r) => {
      if (cancelled) return;
      const kept = readDraft(page);
      setDraft(kept);
      setChosenExtras(restoreExtras(extras, kept.extras));
      if (r.ok) {
        const held = new Map(seatsIn(r.data.cart).map((s) => [seatKey(s), s]));
        setChosen(restoreRates([...held.keys()], kept.rates, (key, typeId) => priceOf(held.get(key)!, typeId) !== null));
        setCart(r.data.cart);
      } else setLoadError(problemText(r.problem));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per attempt; problemText only formats
  }, [attempt]);
  const retry = () => {
    setLoadError(null);
    setCart(undefined);
    setAttempt((n) => n + 1);
  };

  // Time is up: the seats are gone, but the form stays as it is (it is kept in the tab, too).
  const over = useCallback(() => setExpired(true), []);
  const isMine = subscription
    ? cart?.subscription?.slug === slug
    : !cart?.subscription &&
      [...(cart?.seats ?? []), ...(cart?.places ?? []), ...(cart?.flexPasses ?? [])].every((l) => l.eventSlug === slug);
  const mine = cart && isMine ? cart : null;
  const seats = seatsIn(mine);
  // A basket holds one event or subscription: the buyer chose seats for another one (in another tab, or earlier).
  const otherCheckout = mine ? null : checkoutOf(cart ?? null);
  // Back to where the seats were chosen: the date, when they are all for the same one.
  const dates = new Set([...(mine?.seats ?? []), ...(mine?.places ?? [])].map((l) => l.performanceSlug));
  const [onlyDate] = dates.size === 1 && mine?.flexPasses.length === 0 ? dates : [];
  const backTo = !subscription && onlyDate ? ROUTES.publicPerformance(slug, onlyDate) : page;
  const back = t(subscription ? "subscriptionBack" : backTo === page ? "emptyBack" : "dateBack");
  useBasketEnd(endOf(mine), over);

  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: "EUR" });
  /** Its name, with when it gives entry on the date of this seat. */
  const typeName = (s: CartSeat, id: string) => {
    const type = ticketTypes.find((x) => x.id === id);
    const date = type?.dates?.find((d) => d.performanceSlug === s.performanceSlug);
    return [resolveText(type?.name, locale, fallback), date && entryText(date, tEntry)].filter(Boolean).join(" · ");
  };
  const seatName = (s: CartSeat) =>
    s.groupKind === "table" ? tMap("tableSeat", { seat: s.label }) : tMap("rowSeat", { row: s.groupLabel, seat: s.label });
  const placeKey = (p: CartPlace) => `${p.performanceSlug}/${p.ticketTypeId}`;
  const asksName = (typeId: string) => ticketTypes.some((x) => x.id === typeId && x.requiresAttendeeName);
  const typeOf = (s: CartSeat) => chosen[seatKey(s)] ?? s.ticketTypeId ?? ticketTypes[0]?.id ?? "";
  const personsOf = (typeId: string) => ticketTypes.find((x) => x.id === typeId)?.persons ?? 1;
  /** What each seat costs: those of a family ticket share its price. */
  const shares = familySeats(
    seats.map((s) => ({
      performanceId: s.performanceSlug,
      ticketTypeId: typeOf(s),
      persons: personsOf(typeOf(s)),
      price: priceOf(s, typeOf(s)) ?? s.unitPriceCents,
    })),
  ).units.map((u) => u.unit);
  /** The ticket type of every seat when seat `i` gets this one: a family ticket takes other seats along. Null: not possible. */
  const choose = (i: number, typeId: string) =>
    chooseSeatType(
      seats.map((s) => ({ performanceId: s.performanceSlug, ticketTypeId: typeOf(s) })),
      i,
      typeId,
      ticketTypes.map((x) => x.id),
      personsOf,
      (n, id) => priceOf(seats[n]!, id),
    );
  const seatTotal = shares.reduce((sum, cents) => sum + cents, 0);
  const placeTotal = mine?.places.reduce((sum, p) => sum + p.unitPriceCents * p.quantity, 0) ?? 0;
  const flexTotal = mine?.flexPasses.reduce((sum, f) => sum + f.unitPriceCents, 0) ?? 0;
  const fullPrice = seatTotal + extrasCents(extras, chosenExtras) + placeTotal + flexTotal;
  const choices = seats.map((s) => ({
    eventSlug: s.eventSlug,
    performanceSlug: s.performanceSlug,
    seatKey: s.seatKey,
    ticketTypeId: typeOf(s),
  }));
  const bought = extraChoices(chosenExtras);
  const discount = useOrderPrice(
    mine && ticketCount(mine) > 0 && !expired ? (subscription ? { subscriptionSeats: choices } : { choices, extras: bought }) : null,
    mine && Object.keys(chosen).length === 0 && bought.length === 0
      ? { subtotalCents: fullPrice, discounts: mine.discounts, totalCents: mine.totalCents }
      : null,
    (body) => apiRequest("POST", "/checkout/price", { body }),
  );
  const total = discount.price?.totalCents ?? fullPrice;

  const empty = () =>
    submit(async () => {
      const result = await apiRequest("DELETE", "/cart");
      if (!result.ok) return problemText(result.problem);
      setCart(null);
    });

  function onSubmit(form: FormData) {
    const text = (key: string) => String(form.get(key) ?? "").trim();
    if (!mine || expired) return;
    const choiceOf = (s: CartSeat) => ({
      seatKey: s.seatKey,
      ticketTypeId: typeOf(s),
      attendeeName: text(`name-${seatKey(s)}`) || undefined,
    });
    setInvalid(null);
    if (text("email").toLowerCase() !== text("emailRepeat").toLowerCase()) {
      showAt("emailRepeat", t("emailMismatch"));
      return;
    }
    if (discount.unapplied) {
      discount.apply();
      return submit(async () => t("codeApplied"));
    }
    return submit(async () => {
      const result = await apiRequest("POST", "/checkout", {
        body: {
          buyer: { firstName: text("firstName"), lastName: text("lastName"), email: text("email"), phone: text("phone") || null },
          locale,
          termsAccepted: true,
          ...(subscription
            ? { subscriptionSeats: seats.map(choiceOf) }
            : { choices: seats.map((s) => ({ eventSlug: s.eventSlug, performanceSlug: s.performanceSlug, ...choiceOf(s) })) }),
          placeNames: mine.places
            .filter((p) => asksName(p.ticketTypeId))
            .map((p) => ({
              eventSlug: p.eventSlug,
              performanceSlug: p.performanceSlug,
              ticketTypeId: p.ticketTypeId,
              names: form.getAll(`name-${placeKey(p)}`).map((n) => String(n).trim()),
            })),
          flexNames: mine.flexPasses.filter((f) => asksName(f.ticketTypeId)).map((f) => ({ id: f.id, name: text(`name-${f.id}`) })),
          extras: bought,
          discountCode: discount.code,
          expectedTotalCents: total,
        },
      });
      if (!result.ok) {
        // The basket is gone (time over, or already ordered): nothing left to do here.
        if (result.problem.code === "cart_not_found") over();
        // Prices changed since the page was loaded: show the new ones (prices and basket again), the buyer confirms again.
        if (["price_changed", "discount_code_rejected", "extra_not_available"].includes(result.problem.code)) {
          router.refresh();
          discount.refresh();
          const again = await apiRequest("GET", "/cart");
          if (again.ok) setCart(again.data.cart);
        }
        const field = errorField(result.problem, API_FIELDS);
        if (!field) return problemText(result.problem);
        showAt(field, result.problem.code === "invalid_request" ? tCommon("fieldInvalid") : problemText(result.problem));
        return;
      }
      clearDraft();
      router.push(ROUTES.order(result.data.token));
      return LEAVING;
    });
  }

  if (loadError) {
    return (
      <Alert variant="destructive" className="max-w-xl">
        <AlertTitle>{t("loadErrorTitle")}</AlertTitle>
        <AlertDescription className="space-y-3">
          <p>
            {loadError} {t("loadErrorText")}
          </p>
          <Button variant="outline" size="sm" onClick={retry}>
            {t("retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (cart === undefined) {
    return (
      <div role="status" className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <span className="sr-only">{t("loading")}</span>
        <div aria-hidden className="space-y-4">
          <Skeleton className="h-6 w-40" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
          </div>
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
        <Skeleton aria-hidden className="h-64 rounded-xl" />
      </div>
    );
  }
  if (otherCheckout) {
    return (
      <div className="space-y-3">
        <h2 className="text-xl font-semibold">{t("otherEventTitle")}</h2>
        <p className="text-muted-foreground">{t("otherEventText")}</p>
        <div className="flex flex-wrap gap-2">
          <Link href={otherCheckout} className={buttonVariants()}>
            {t("otherEventGo")}
          </Link>
          <BusyButton variant="outline" pending={pending} onClick={() => void empty()}>
            {t("otherEventEmpty")}
          </BusyButton>
          <Link href={page} className={buttonVariants({ variant: "outline" })}>
            {back}
          </Link>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
    );
  }
  if (!mine || ticketCount(mine) === 0) {
    return (
      <div className="space-y-3">
        <h2 className="text-xl font-semibold">{t("emptyTitle")}</h2>
        <p className="text-muted-foreground">{t("emptyText")}</p>
        <Link href={page} className={buttonVariants({ variant: "outline" })}>
          {back}
        </Link>
      </div>
    );
  }

  /** A buyer field with its label, hint and error, kept from the draft. */
  const field = (name: (typeof BUYER_FIELDS)[number], props: React.ComponentProps<typeof Input>, hint?: string) => (
    <Field data-invalid={!!errorFor(name) || undefined}>
      <FieldLabel htmlFor={name}>{t(name)}</FieldLabel>
      <Input id={name} name={name} defaultValue={draft.buyer[name]} {...props} {...invalidProps(name, errorFor(name))} />
      <FieldError id={errorId(name)}>{errorFor(name)}</FieldError>
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  );
  /** A link to the organization's own page, in a new tab so the basket stays open. */
  const outside = (href: string, chunks: React.ReactNode) => (
    <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium underline">
      {chunks}
      <span className="sr-only"> {t("newTab")}</span>
    </a>
  );
  const when = (startsAt: string) => format.dateTime(new Date(startsAt), { dateStyle: "medium", timeStyle: "short", timeZone });
  /** When a seat is for: its date, or all those of the subscription. */
  const seatWhen = (s: CartSeat) =>
    mine.subscription
      ? tCart("subscriptionOf", { name: resolveText(mine.subscription.name, locale, fallback), count: mine.subscription.dates.length })
      : when(s.startsAt);
  // A field per ticket whose ticket type asks for a name.
  const named = [
    ...seats
      .filter((s) => asksName(typeOf(s)))
      .map((s) => ({ field: `name-${seatKey(s)}`, id: `name-${seatKey(s)}`, label: `${seatName(s)} · ${seatWhen(s)}` })),
    ...mine.places
      .filter((p) => asksName(p.ticketTypeId))
      .flatMap((p) =>
        Array.from({ length: p.quantity * p.persons }, (_, i) => ({
          field: `name-${placeKey(p)}`,
          id: `name-${placeKey(p)}-${i}`,
          label: [
            `${resolveText(p.ticketTypeName, locale, fallback)}${p.quantity * p.persons > 1 ? ` ${i + 1}` : ""}`,
            p.passDates ? null : when(p.startsAt),
          ]
            .filter(Boolean)
            .join(" · "),
        })),
      ),
    ...mine.flexPasses
      .filter((f) => asksName(f.ticketTypeId))
      .map((f) => ({
        field: `name-${f.id}`,
        id: `name-${f.id}`,
        label: `${resolveText(f.ticketTypeName, locale, fallback)} · ${flexText(f, format, timeZone)}`,
      })),
  ];
  const names = restoreNames(
    named.map((n) => n.id),
    draft.names,
  );
  const fillMyName = (id: string) => {
    const value = (field: string) => (document.getElementById(field) as HTMLInputElement).value.trim();
    const input = document.getElementById(id) as HTMLInputElement;
    input.value = `${value("firstName")} ${value("lastName")}`.trim();
    saveDraft(page, typedIn(input.form!));
  };
  return (
    <form
      onSubmit={submitHandler(onSubmit)}
      onChange={(e) => saveDraft(page, typedIn(e.currentTarget))}
      className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]"
    >
      <div className="space-y-8">
        <FieldSet>
          <FieldLegend>{t("details")}</FieldLegend>
          <FieldGroup>
            <div className="grid gap-4 sm:grid-cols-2">
              {field("firstName", { autoComplete: "given-name", maxLength: 80, required: true })}
              {field("lastName", { autoComplete: "family-name", maxLength: 80, required: true })}
            </div>
            {field("email", { type: "email", autoComplete: "email", maxLength: 254, required: true }, t("emailHint"))}
            {field("emailRepeat", { type: "email", autoComplete: "off", maxLength: 254, required: true })}
            {field("phone", { type: "tel", autoComplete: "tel", maxLength: 30 })}
          </FieldGroup>
        </FieldSet>

        {named.length > 0 && (
          <FieldSet>
            <FieldLegend>{t("names")}</FieldLegend>
            <FieldDescription>{t("namesHint")}</FieldDescription>
            <FieldGroup>
              {named.map((n, i) => (
                <Field key={n.id}>
                  <FieldLabel htmlFor={n.id}>{n.label}</FieldLabel>
                  <Input
                    id={n.id}
                    name={n.field}
                    defaultValue={names[n.id]}
                    required
                    maxLength={MAX_ATTENDEE_NAME_LENGTH}
                    autoComplete="off"
                  />
                  {i === 0 && (
                    <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => fillMyName(n.id)}>
                      {t("myName")}
                    </Button>
                  )}
                </Field>
              ))}
            </FieldGroup>
          </FieldSet>
        )}

        {extras.length > 0 && (
          <FieldSet>
            <FieldLegend>{t("extras")}</FieldLegend>
            <FieldDescription>{t("extrasHint")}</FieldDescription>
            <ExtraFields
              extras={extras}
              chosen={chosenExtras}
              onChange={(next) => {
                setChosenExtras(next);
                saveDraft(page, { extras: next });
              }}
              fallback={fallback}
              texts={{ left: (count) => t("extraLeft", { count }), soldOut: t("extraSoldOut"), free: t("free") }}
            />
          </FieldSet>
        )}

        <div className="space-y-2 text-sm">
          <label className="flex items-start gap-2">
            <input type="checkbox" id="terms" name="terms" required className="mt-0.5" {...invalidProps("terms", errorFor("terms"))} />
            <span>{links.termsUrl ? t.rich("termsLinked", { link: (chunks) => outside(links.termsUrl!, chunks) }) : t("terms")}</span>
          </label>
          <FieldError id={errorId("terms")}>{errorFor("terms")}</FieldError>
          {links.privacyUrl && (
            <p className="text-muted-foreground">{t.rich("privacy", { link: (chunks) => outside(links.privacyUrl!, chunks) })}</p>
          )}
        </div>
      </div>

      <aside aria-label={t("tickets")} className="flex flex-col gap-3 self-start rounded-xl border bg-card p-4">
        <h2 className="font-semibold">{t("tickets")}</h2>
        {expired ? (
          <Alert variant="destructive">
            <AlertDescription>
              {t("expiredText")}{" "}
              <Link href={backTo} className="font-medium underline">
                {t("chooseAgain")}
              </Link>
            </AlertDescription>
          </Alert>
        ) : (
          <CartTimer expiresAt={endOf(mine)} />
        )}
        <ul className="divide-y text-sm">
          {seats.map((s, i) => {
            const options = ticketTypes.filter((x) => priceOf(s, x.id) !== null);
            const price = shares[i]!;
            const early = ticketTypes.find((x) => x.id === typeOf(s))?.early;
            return (
              <li key={seatKey(s)} className="space-y-1.5 py-2.5">
                <div className="flex justify-between gap-2">
                  <span>
                    {seatName(s)}
                    <span className="block text-sm text-muted-foreground">{seatWhen(s)}</span>
                  </span>
                  <span>{price === 0 ? t("free") : euros(price)}</span>
                </div>
                {options.length > 1 ? (
                  <NativeSelect
                    aria-label={t("ticketType", { seat: seatName(s) })}
                    value={typeOf(s)}
                    onChange={(e) => {
                      const next = choose(i, e.target.value);
                      if (!next) return;
                      const rates = Object.fromEntries(seats.map((x, n) => [seatKey(x), next[n]!]));
                      setChosen(rates);
                      saveDraft(page, { rates });
                    }}
                    className="w-full"
                  >
                    {options.map((x) => {
                      const p = priceOf(s, x.id)!;
                      return (
                        <option key={x.id} value={x.id} disabled={x.persons > 1 && x.id !== typeOf(s) && !choose(i, x.id)}>
                          {x.persons > 1 ? t("seatsOfFamily", { ticket: typeName(s, x.id), count: x.persons }) : typeName(s, x.id)} —{" "}
                          {p === 0 ? t("free") : euros(p)}
                        </option>
                      );
                    })}
                  </NativeSelect>
                ) : (
                  <span className="block text-sm text-muted-foreground">{typeName(s, typeOf(s))}</span>
                )}
                {early && <span className="block text-sm text-muted-foreground">{earlyText(early, null, format, tEarly, timeZone)}</span>}
              </li>
            );
          })}
          {mine.places.map((p) => (
            <li key={`${p.performanceSlug}/${p.ticketTypeId}`} className="flex justify-between gap-2 py-2.5">
              <span>
                {p.quantity} × {resolveText(p.ticketTypeName, locale, fallback)}
                {p.persons > 1 && ` (${tPublic("persons", { count: p.persons })})`}
                <span className="block text-sm text-muted-foreground">
                  {p.passDates ? passText(p.passDates, format, tEntry, timeZone) : when(p.startsAt)}
                </span>
              </span>
              <span>{p.unitPriceCents === 0 ? t("free") : euros(p.unitPriceCents * p.quantity)}</span>
            </li>
          ))}
          {mine.flexPasses.map((f) => (
            <li key={f.id} className="flex justify-between gap-2 py-2.5">
              <span>
                {resolveText(f.ticketTypeName, locale, fallback)}
                <span className="block text-sm text-muted-foreground">{flexText(f, format, timeZone)}</span>
              </span>
              <span>{f.unitPriceCents === 0 ? t("free") : euros(f.unitPriceCents)}</span>
            </li>
          ))}
          {extras
            .filter((e) => (chosenExtras[e.id] ?? 0) > 0)
            .map((e) => (
              <li key={e.id} className="flex justify-between gap-2 py-2.5">
                <span>
                  {chosenExtras[e.id]} × {resolveText(e.name, locale, fallback)}
                </span>
                <span>{e.priceCents === 0 ? t("free") : euros(e.priceCents * chosenExtras[e.id]!)}</span>
              </li>
            ))}
        </ul>
        {!subscription && seats.length > 1 && ticketTypes.some((x) => x.persons > 1) && (
          <p className="text-sm text-muted-foreground">{t("familyHint")}</p>
        )}

        <div className="mt-auto space-y-3">
          <DiscountCodeField state={discount} disabled={expired} />
          <DiscountLines discounts={discount.price?.discounts ?? []} fallback={fallback} />
          <p className="flex justify-between border-t pt-3 font-semibold">
            <span>{tCart("total")}</span>
            <span>{euros(total)}</span>
          </p>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <BusyButton type="submit" className="h-11 w-full text-base" pending={pending || discount.pending} disabled={expired}>
            {total > 0 ? t("submit") : t("submitFree")}
          </BusyButton>
          {/* The button only greys out while the order goes in: a screen reader hears it here. */}
          <p role="status" className="sr-only">
            {pending ? t("submitting") : ""}
          </p>
          <Link href={backTo} className="block text-center text-sm underline">
            {back}
          </Link>
        </div>
      </aside>
    </form>
  );
}
