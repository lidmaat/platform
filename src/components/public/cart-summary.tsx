"use client";

import { XIcon } from "lucide-react";
import Link from "next/link";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { type MouseEvent, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { DiscountLines } from "@/components/common/order-price";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { ROUTES } from "@/core/constants";
import { serverNow } from "@/lib/server-clock";
import { cn } from "@/lib/utils";
import { passText } from "@/core/events";
import { type Locale } from "@/core/locale";
import { resolveText } from "@/core/text";
import type { components } from "@/api/openapi-types";
import { BusyButton } from "@/components/common/busy-button";

export type Cart = components["schemas"]["Cart"];
export type CartSeat = components["schemas"]["CartSeat"];
export type CartPlace = components["schemas"]["CartPlace"];

// What the buyer's basket holds, with its timer and total: shared by the seat map and the places
// chooser of a performance. The server owns the basket; this only shows it. The panel is always there,
// also when the basket is empty: the total reads € 0,00 and the order button is grayed out.

const SECOND = 1000;

/** From this much time left the buyer is warned, once, that the basket is about to run out. */
const WARN_BEFORE_MS = 2 * 60 * SECOND;

const timeLeft = (expiresAt: string, now: number) => Math.max(0, new Date(expiresAt).getTime() - now);

/** When this basket's time ends; an empty one has no timer to run out. */
export const endOf = (cart: Cart | null): string | null => (cart && ticketCount(cart) > 0 ? cart.expiresAt : null);

/** Calls `onOver` once when `expiresAt` is reached. Renders nothing while it waits, so the page (a seat map) stands still. */
export function useBasketEnd(expiresAt: string | null, onOver: () => void): void {
  // Once per basket time: a new `onOver` does not call it again.
  const overFor = useRef<string | null>(null);
  useEffect(() => {
    if (!expiresAt) return;
    const check = () => {
      if (timeLeft(expiresAt, serverNow()) > 0 || overFor.current === expiresAt) return;
      overFor.current = expiresAt;
      onOver();
    };
    const first = setTimeout(check, 0);
    const timer = setInterval(check, SECOND);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [expiresAt, onOver]);
}

/** Time left until `expiresAt`, counted down every second. */
function useTimeLeft(expiresAt: string | null): number | null {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (!expiresAt) return;
    // Right away (the clock may be behind by the time the basket was read), then every second.
    const first = setTimeout(() => setNow(serverNow()), 0);
    const timer = setInterval(() => setNow(serverNow()), SECOND);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [expiresAt]);
  return expiresAt ? timeLeft(expiresAt, now) : null;
}

/** A seat as the buyer reads it: "Rij B, plaats 4" or "Tafel 3, plaats 2". Any seat with these fields, a basket line or one of the plan. */
export function useSeatName() {
  const tMap = useTranslations("seatMap");
  return useCallback(
    (s: Pick<CartSeat, "groupKind" | "groupLabel" | "label">) =>
      s.groupKind === "table" ? tMap("tableSeat", { seat: s.label }) : tMap("rowSeat", { row: s.groupLabel, seat: s.label }),
    [tMap],
  );
}

/** The seats in the basket; one of a subscription is there once, for all its dates. */
export const seatsIn = (cart: Cart | null): CartSeat[] => cart?.subscription?.seats ?? cart?.seats ?? [];

/** How many tickets the basket holds: one per seat and per flex pass, plus one per person for the places. */
export const ticketCount = (cart: Cart | null) =>
  seatsIn(cart).length + (cart?.flexPasses.length ?? 0) + (cart?.places.reduce((n, p) => n + p.quantity * p.persons, 0) ?? 0);

/** Where this basket is ordered; null while it is empty. */
export function checkoutOf(cart: Cart | null): string | null {
  if (cart?.subscription) return ROUTES.publicSubscriptionCheckout(cart.subscription.slug);
  const slug = (cart?.seats[0] ?? cart?.places[0] ?? cart?.flexPasses[0])?.eventSlug;
  return slug ? ROUTES.publicCheckout(slug) : null;
}

/** What the basket holds in one sentence, for a screen reader: "3 tickets in je mandje, totaal € 37,50." */
export function useBasketText() {
  const t = useTranslations("public.cart");
  const format = useFormatter();
  return useCallback(
    (cart: Cart | null) => {
      const count = ticketCount(cart);
      if (!cart || count === 0) return t("basketEmpty");
      return t("basketStatus", { count, total: format.number(cart.totalCents / 100, { style: "currency", currency: "EUR" }) });
    },
    [t, format],
  );
}

/** The dates chosen for a flex pass: "vr 2 jul 20:00, za 3 jul 20:00". */
export const flexText = (f: Cart["flexPasses"][number], format: ReturnType<typeof useFormatter>, timeZone: string) =>
  format.list(
    f.dates.map((d) =>
      format.dateTime(new Date(d), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone }),
    ),
  );

const clock = (ms: number) => {
  const total = Math.ceil(ms / SECOND);
  const minutes = Math.floor(total / 60);
  const two = (n: number) => String(n).padStart(2, "0");
  // Places offered from a waiting list are kept for hours.
  const upToSeconds = minutes < 60 ? minutes : `${Math.floor(minutes / 60)}:${two(minutes % 60)}`;
  return `${upToSeconds}:${two(total % 60)}`;
};

/**
 * How long the seats stay reserved: a clock to see, said aloud once a minute (not every second),
 * and a warning when the time is nearly up.
 */
export function CartTimer({ expiresAt }: { expiresAt: string | null }) {
  const t = useTranslations("public.cart");
  const left = useTimeLeft(expiresAt);
  if (left === null || left === 0) return null;
  const minutes = Math.ceil(left / (60 * SECOND));
  return (
    <>
      <p className="text-sm">
        <span aria-hidden className="tabular-nums">
          {t("timer", { time: clock(left) })}
        </span>
        <span className="sr-only" role="status">
          {minutes < 120 ? t("timerMinutes", { count: minutes }) : t("timerHours", { count: Math.floor(minutes / 60) })}
        </span>
      </p>
      {left <= WARN_BEFORE_MS && (
        <Alert className="border-warning bg-warning-soft text-warning">
          <AlertDescription>{t("expiringSoon")}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

/** Nothing has the focus: it was on something that is gone. */
const focusLost = () => !document.activeElement || document.activeElement === document.body;

/**
 * Removing a line takes its button away, and the focus with it (WCAG 2.4.3); so does the button being
 * disabled while the server answers. Once it has, the focus goes to the button now in that place (the
 * same one if removing failed, else the next or the last), or, when the last line went, to the basket's
 * heading. Only when the focus was lost: a buyer who moved on keeps it there.
 */
function useRefocusAfterRemove(list: RefObject<HTMLUListElement | null>, cart: Cart | null, pending: boolean) {
  const target = useRef<{ index: number; heading: HTMLElement | null } | null>(null);
  useEffect(() => {
    const wanted = target.current;
    if (!wanted || pending) return;
    target.current = null;
    if (!focusLost()) return;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>("button") ?? [];
    const button = buttons[Math.min(wanted.index, buttons.length - 1)];
    // The last line went: the list is empty now, the focus goes to the heading.
    if (button) button.focus();
    else wanted.heading?.focus();
  }, [cart, pending, list]);
  return (e: MouseEvent<HTMLElement>) => {
    const buttons = [...(list.current?.querySelectorAll("button") ?? [])];
    target.current = {
      index: Math.max(0, buttons.indexOf(e.currentTarget as HTMLButtonElement)),
      heading: e.currentTarget.closest("aside")?.querySelector<HTMLElement>("h2, h3") ?? null,
    };
  };
}

export function CartSummary({
  cart,
  performanceSlug,
  timeZone,
  fallback,
  pending,
  unsettled = false,
  onRemoveSeat,
  onRemovePlace,
  onRemoveFlex,
}: {
  /** The basket, or null when there is none yet: the panel stays, with a grayed out order button. */
  cart: Cart | null;
  /** The performance the page is about: lines of another one say when they are. Null on the page of a subscription. */
  performanceSlug: string | null;
  timeZone: string;
  fallback: Locale;
  pending: boolean;
  /** The buyer changed something that is not in the basket yet: no way to the checkout until it is. */
  unsettled?: boolean;
  onRemoveSeat: (seat: CartSeat) => void;
  onRemovePlace: (place: CartPlace) => void;
  onRemoveFlex: (id: string) => void;
}) {
  const t = useTranslations("public.cart");
  const format = useFormatter();
  const locale = useLocale();
  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: "EUR" });
  const seatName = useSeatName();
  const tPublic = useTranslations("public");
  const tEntry = useTranslations("public.entry");
  const list = useRef<HTMLUListElement>(null);
  const refocus = useRefocusAfterRemove(list, cart, pending);
  const seats = seatsIn(cart);
  const subscription = cart?.subscription;
  const places = cart?.places ?? [];
  const when = (slug: string, startsAt: string) =>
    slug !== performanceSlug && (
      <span className="block text-sm text-muted-foreground">
        {format.dateTime(new Date(startsAt), { dateStyle: "medium", timeStyle: "short", timeZone })}
      </span>
    );

  return (
    <>
      <CartTimer expiresAt={endOf(cart)} />
      <ul ref={list} className="divide-y text-sm">
        {seats.map((s) => (
          <li key={`${s.performanceSlug}/${s.seatKey}`} className="flex items-center justify-between gap-2 py-2">
            <span>
              {seatName(s)}
              {subscription ? (
                <span className="block text-sm text-muted-foreground">
                  {t("subscriptionOf", { name: resolveText(subscription.name, locale, fallback), count: subscription.dates.length })}
                </span>
              ) : (
                when(s.performanceSlug, s.startsAt)
              )}
            </span>
            <span className="flex items-center gap-1">
              {euros(s.unitPriceCents)}
              <BusyButton
                type="button"
                variant="ghost"
                size="icon-sm"
                pending={pending}
                aria-label={t("remove", { seat: seatName(s) })}
                onClick={(e) => {
                  refocus(e);
                  onRemoveSeat(s);
                }}
              >
                <XIcon />
              </BusyButton>
            </span>
          </li>
        ))}
        {places.map((p) => {
          const name = `${p.quantity} × ${resolveText(p.ticketTypeName, locale, fallback)}${p.persons > 1 ? ` (${tPublic("persons", { count: p.persons })})` : ""}`;
          return (
            <li key={`${p.performanceSlug}/${p.ticketTypeId}`} className="flex items-center justify-between gap-2 py-2">
              <span>
                {name}
                {p.passDates ? (
                  <span className="block text-sm text-muted-foreground">{passText(p.passDates, format, tEntry, timeZone)}</span>
                ) : (
                  when(p.performanceSlug, p.startsAt)
                )}
              </span>
              <span className="flex items-center gap-1">
                {euros(p.unitPriceCents * p.quantity)}
                <BusyButton
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  pending={pending}
                  aria-label={t("remove", { seat: name })}
                  onClick={(e) => {
                    refocus(e);
                    onRemovePlace(p);
                  }}
                >
                  <XIcon />
                </BusyButton>
              </span>
            </li>
          );
        })}
        {cart?.flexPasses.map((f) => {
          const name = resolveText(f.ticketTypeName, locale, fallback);
          return (
            <li key={f.id} className="flex items-center justify-between gap-2 py-2">
              <span>
                {name}
                <span className="block text-sm text-muted-foreground">{flexText(f, format, timeZone)}</span>
              </span>
              <span className="flex items-center gap-1">
                {euros(f.unitPriceCents)}
                <BusyButton
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  pending={pending}
                  aria-label={t("remove", { seat: `${name} (${flexText(f, format, timeZone)})` })}
                  onClick={(e) => {
                    refocus(e);
                    onRemoveFlex(f.id);
                  }}
                >
                  <XIcon />
                </BusyButton>
              </span>
            </li>
          );
        })}
      </ul>
      {/* At the bottom of the panel when the panel is taller than the basket. */}
      <div className="mt-auto space-y-3">
        <DiscountLines discounts={cart?.discounts ?? []} fallback={fallback} />
        <p className="flex justify-between border-t pt-3 font-semibold">
          <span>{t("total")}</span>
          <span>{euros(cart?.totalCents ?? 0)}</span>
        </p>
        <CheckoutLink href={unsettled ? null : checkoutOf(cart)} className="h-11 w-full text-base" />
      </div>
    </>
  );
}

/** The way to checkout; while the basket is empty (or changing) a grayed out link without an address, so nothing can follow it. */
function CheckoutLink({ href, className }: { href: string | null; className: string }) {
  const t = useTranslations("public.cart");
  const style = cn(buttonVariants(), className);
  if (!href)
    return (
      <span role="link" aria-disabled="true" className={cn(style, "opacity-50")}>
        {t("placeOrder")}
      </span>
    );
  return (
    <Link href={href} className={style}>
      {t("placeOrder")}
    </Link>
  );
}

/**
 * On a phone the basket sits below the plan or the list: this bar at the bottom of the screen keeps the
 * count, the total, the time left and the way to checkout in sight — also while the basket is empty, with
 * the order button grayed out until something is chosen. Hidden from screen readers but for its
 * link: they hear the basket itself (and its changes, through the announcer).
 */
export function BasketBar({ cart, unsettled = false }: { cart: Cart | null; unsettled?: boolean }) {
  const t = useTranslations("public.cart");
  const format = useFormatter();
  const count = ticketCount(cart);
  const left = useTimeLeft(endOf(cart));
  // The time is up: the basket is being cleared, the panel in the page says so.
  if (left === 0) return null;
  return (
    <div
      data-basket-bar
      className="sticky bottom-0 z-10 -mx-4 flex items-center justify-between gap-3 border-t bg-background px-4 py-3 shadow-lift lg:hidden"
    >
      <p aria-hidden className="text-sm">
        <span className="block font-semibold tabular-nums">
          {t("barSummary", { count, total: format.number((cart?.totalCents ?? 0) / 100, { style: "currency", currency: "EUR" }) })}
        </span>
        {left !== null && <span className="tabular-nums text-muted-foreground">{t("barTimer", { time: clock(left) })}</span>}
      </p>
      <CheckoutLink href={unsettled ? null : checkoutOf(cart)} className="h-11 px-4" />
    </div>
  );
}
