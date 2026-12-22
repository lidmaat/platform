"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { type Cart, type CartSeat, CartTimer, useCountdown } from "@/components/public/cart-summary";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldSet, FieldLegend } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { ROUTES } from "@/core/constants";
import { priceInZone } from "@/core/events";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/core/locale";
import { resolveText } from "@/core/text";
import { errorField, errorId, type ErrorFields, invalidProps, LEAVING, submitHandler, useProblemText, useSubmit } from "@/lib/forms";
import { apiRequest } from "@/lib/api-client";
import type { CheckoutTicketType } from "@/modules/events";

// The last step before paying (design doc 05 §3, step 5–6): which ticket type for each seat, who the
// buyer is, and the order is placed. The server owns the basket and works the prices out again;
// this shows the same sum so the buyer is not surprised. The basket's timer keeps running.

// What the buyer typed, kept for this tab: when the time runs out they choose again and come back
// to a filled-in form. Gone once the order is placed (or the tab is closed).
const DRAFT_KEY = "lidmaat.checkout.buyer";
const DRAFT_FIELDS = ["firstName", "lastName", "email", "emailRepeat", "phone"] as const;
type Draft = Partial<Record<(typeof DRAFT_FIELDS)[number], string>>;

function readDraft(): Draft {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function writeDraft(form: HTMLFormElement | null) {
  if (!form) return;
  const data = new FormData(form);
  const draft = Object.fromEntries(DRAFT_FIELDS.map((k) => [k, String(data.get(k) ?? "")]));
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Storage may be off (private window): the form still works, it only forgets.
  }
}

/** The form field of a body field the API refuses. */
const API_FIELDS: ErrorFields = {
  "buyer.firstName": "firstName",
  "buyer.lastName": "lastName",
  "buyer.email": "email",
  "buyer.phone": "phone",
  termsAccepted: "terms",
};

function clearDraft() {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // As above.
  }
}

export function CheckoutForm({
  eventSlug,
  ticketTypes,
  fallback,
  timeZone,
  links,
}: {
  eventSlug: string;
  ticketTypes: CheckoutTicketType[];
  fallback: Locale;
  timeZone: string;
  /** The organization's terms of sale and privacy statement, when it has them. */
  links: { termsUrl: string | null; privacyUrl: string | null };
}) {
  const t = useTranslations("public.checkout");
  const tCart = useTranslations("public.cart");
  const tMap = useTranslations("seatMap");
  const tCommon = useTranslations("common");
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
  // `undefined`: still asking the server; `null`: nothing to order.
  const [cart, setCart] = useState<Cart | null | undefined>(undefined);
  // Why the basket could not be read (offline, a server error): not the same as an empty basket,
  // whose seats would then look lost while they are still held.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  // The ticket type chosen per seat; a seat that is not in here has the one it came with.
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Draft>({});

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void apiRequest("GET", "/cart").then((r) => {
      if (cancelled) return;
      setDraft(readDraft());
      if (r.ok) setCart(r.data.cart);
      else setLoadError(problemText(r.problem));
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
  const mine = cart && [...cart.seats, ...cart.places].every((l) => l.eventSlug === eventSlug) ? cart : null;
  // A basket holds one event: the buyer chose seats for another one (in another tab, or earlier).
  const otherEvent = !mine ? (cart?.seats[0]?.eventSlug ?? cart?.places[0]?.eventSlug ?? null) : null;
  const hasTickets = !!mine && mine.seats.length + mine.places.length > 0;
  const left = useCountdown(hasTickets ? mine.expiresAt : null, over);

  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: "EUR" });
  const typeName = (id: string) => resolveText(ticketTypes.find((x) => x.id === id)?.name, locale, fallback);
  const seatKey = (s: CartSeat) => `${s.performanceSlug}/${s.seatKey}`;
  const seatName = (s: CartSeat) =>
    s.groupKind === "table" ? tMap("tableSeat", { seat: s.label }) : tMap("rowSeat", { row: s.groupLabel, seat: s.label });
  const typeOf = (s: CartSeat) => chosen[seatKey(s)] ?? s.ticketTypeId ?? ticketTypes[0]?.id ?? "";
  /** The price of this seat with the chosen type; null when that type does not sell there. */
  const priceOf = (s: CartSeat, typeId: string): number | null => {
    const type = ticketTypes.find((x) => x.id === typeId);
    const price = type ? priceInZone(type, s.zoneKey) : "unavailable";
    return price === "unavailable" ? null : (price ?? 0);
  };
  const total = useMemo(() => {
    if (!mine) return 0;
    const seats = mine.seats.reduce((sum, s) => sum + (priceOf(s, typeOf(s)) ?? s.unitPriceCents), 0);
    return seats + mine.places.reduce((sum, p) => sum + p.unitPriceCents * p.quantity, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers only read `chosen`, `ticketTypes` and `mine`
  }, [mine, chosen, ticketTypes]);

  function onSubmit(form: FormData) {
    const text = (key: string) => String(form.get(key) ?? "").trim();
    if (!mine || expired) return;
    setInvalid(null);
    if (text("email").toLowerCase() !== text("emailRepeat").toLowerCase()) {
      showAt("emailRepeat", t("emailMismatch"));
      return;
    }
    return submit(async () => {
      const result = await apiRequest("POST", "/checkout", {
        body: {
          buyer: { firstName: text("firstName"), lastName: text("lastName"), email: text("email"), phone: text("phone") || null },
          locale,
          termsAccepted: true,
          choices: mine.seats.map((s) => ({
            eventSlug: s.eventSlug,
            performanceSlug: s.performanceSlug,
            seatKey: s.seatKey,
            ticketTypeId: typeOf(s),
          })),
          expectedTotalCents: total,
        },
      });
      if (!result.ok) {
        // The basket is gone (time over, or already ordered): nothing left to do here.
        if (result.problem.code === "cart_not_found") over();
        // Prices changed since the page was loaded: show the new ones (prices and basket again), the buyer confirms again.
        if (result.problem.code === "price_changed") {
          router.refresh();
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
      <div role="status" className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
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
  if (otherEvent) {
    return (
      <div className="space-y-3">
        <h2 className="text-xl font-semibold">{t("otherEventTitle")}</h2>
        <p className="text-muted-foreground">{t("otherEventText")}</p>
        <div className="flex flex-wrap gap-2">
          <Link href={ROUTES.publicCheckout(otherEvent)} className={buttonVariants()}>
            {t("otherEventGo")}
          </Link>
          <Link href={ROUTES.publicEvent(eventSlug)} className={buttonVariants({ variant: "outline" })}>
            {t("emptyBack")}
          </Link>
        </div>
      </div>
    );
  }
  if (!mine || !hasTickets) {
    return (
      <div className="space-y-3">
        <h2 className="text-xl font-semibold">{t("emptyTitle")}</h2>
        <p className="text-muted-foreground">{t("emptyText")}</p>
        <Link href={ROUTES.publicEvent(eventSlug)} className={buttonVariants({ variant: "outline" })}>
          {t("emptyBack")}
        </Link>
      </div>
    );
  }

  /** A buyer field with its label, hint and error, kept from the draft. */
  const field = (name: keyof Draft, props: React.ComponentProps<typeof Input>, hint?: string) => (
    <Field data-invalid={!!errorFor(name) || undefined}>
      <FieldLabel htmlFor={name}>{t(name)}</FieldLabel>
      <Input id={name} name={name} defaultValue={draft[name]} {...props} {...invalidProps(name, errorFor(name))} />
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
  return (
    <form
      onSubmit={submitHandler(onSubmit)}
      onChange={(e) => writeDraft(e.currentTarget)}
      className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]"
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

        <div className="space-y-2 text-sm">
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              id="terms"
              name="terms"
              required
              className="mt-0.5 size-4"
              {...invalidProps("terms", errorFor("terms"))}
            />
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
              <Link href={ROUTES.publicEvent(eventSlug)} className="font-medium underline">
                {t("chooseAgain")}
              </Link>
            </AlertDescription>
          </Alert>
        ) : (
          <CartTimer left={left} />
        )}
        <ul className="divide-y text-sm">
          {mine.seats.map((s) => {
            const options = ticketTypes.filter((x) => priceOf(s, x.id) !== null);
            const price = priceOf(s, typeOf(s)) ?? s.unitPriceCents;
            return (
              <li key={seatKey(s)} className="space-y-1.5 py-2.5">
                <div className="flex justify-between gap-2">
                  <span>
                    {seatName(s)}
                    <span className="block text-sm text-muted-foreground">{when(s.startsAt)}</span>
                  </span>
                  <span>{price === 0 ? t("free") : euros(price)}</span>
                </div>
                {options.length > 1 ? (
                  <NativeSelect
                    aria-label={t("ticketType", { seat: seatName(s) })}
                    value={typeOf(s)}
                    onChange={(e) => setChosen((c) => ({ ...c, [seatKey(s)]: e.target.value }))}
                    className="w-full"
                  >
                    {options.map((x) => {
                      const p = priceOf(s, x.id)!;
                      return (
                        <option key={x.id} value={x.id}>
                          {typeName(x.id)} — {p === 0 ? t("free") : euros(p)}
                        </option>
                      );
                    })}
                  </NativeSelect>
                ) : (
                  <span className="block text-sm text-muted-foreground">{typeName(typeOf(s))}</span>
                )}
              </li>
            );
          })}
          {mine.places.map((p) => (
            <li key={`${p.performanceSlug}/${p.ticketTypeId}`} className="flex justify-between gap-2 py-2.5">
              <span>
                {p.quantity} × {resolveText(p.ticketTypeName, locale, fallback)}
                <span className="block text-sm text-muted-foreground">{when(p.startsAt)}</span>
              </span>
              <span>{p.unitPriceCents === 0 ? t("free") : euros(p.unitPriceCents * p.quantity)}</span>
            </li>
          ))}
        </ul>

        <div className="mt-auto space-y-3">
          <p className="flex justify-between border-t pt-3 font-semibold">
            <span>{tCart("total")}</span>
            <span>{euros(total)}</span>
          </p>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Button type="submit" className="w-full" disabled={pending || expired} aria-busy={pending}>
            {total > 0 ? t("submit") : t("submitFree")}
          </Button>
          {/* The button only greys out while the order goes in: a screen reader hears it here. */}
          <p role="status" className="sr-only">
            {pending ? t("submitting") : ""}
          </p>
          <Link href={ROUTES.publicEvent(eventSlug)} className="block text-center text-sm underline">
            {t("emptyBack")}
          </Link>
        </div>
      </aside>
    </form>
  );
}
