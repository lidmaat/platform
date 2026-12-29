"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BasketBar,
  type Cart,
  type CartPlace,
  type CartSeat,
  CartSummary,
  seatsIn,
  endOf,
  ticketCount,
  useBasketEnd,
  useBasketText,
  useSeatName,
} from "@/components/public/cart-summary";
import { releaseSeat, useAnnouncer } from "@/components/public/use-basket";
import { SeatMap } from "@/components/seating/seat-map";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { SeatStatus } from "@/core/events";
import type { Locale } from "@/core/locale";
import { type ApiResult, apiRequest } from "@/lib/api-client";
import { useApiAction } from "@/lib/forms";
import type { Layout } from "@/seating/layout";

/**
 * Choosing seats for a subscription: a click takes the seat on all its dates, or on none. Without live updates (it would
 * be a stream per date): the server says which seats are gone, and the page reads the plan again.
 */
export function SubscriptionPicker({
  slug,
  layout,
  unavailable,
  locale,
  fallback,
  title,
  timeZone,
  canOrder,
  seatPrices,
}: {
  slug: string;
  layout: Layout;
  /** The seats that are not free on every date. */
  unavailable: Record<string, Exclude<SeatStatus, "available">>;
  locale: Locale;
  fallback: Locale;
  title: string;
  timeZone: string;
  canOrder: boolean;
  /** What a seat costs per zone, as text ("" for seats without one). */
  seatPrices: Record<string, string>;
}) {
  const t = useTranslations("public.cart");
  const tCheckout = useTranslations("public.checkout");
  const router = useRouter();
  const { announce, region } = useAnnouncer();
  const seatName = useSeatName();
  const basketText = useBasketText();
  const { run, pending, error, clearError } = useApiAction({ refresh: false });
  const [cart, setCart] = useState<Cart | null>(null);
  // Choosing sends all the seats at once: before the basket is known, that would let go of the ones already in it.
  const [basketRead, setBasketRead] = useState<"busy" | "failed" | "done">("busy");
  const [notice, setNotice] = useState<string | null>(null);
  // Seats the server refused since the plan was read.
  const [taken, setTaken] = useState<ReadonlySet<string>>(new Set());
  const [choosing, setChoosing] = useState<string | null>(null);
  // Ours when the page was made, given back since: the page still has them as taken.
  const [released, setReleased] = useState<ReadonlySet<string>>(new Set());

  const [tries, setTries] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void apiRequest("GET", "/cart").then((r) => {
      if (cancelled) return;
      if (r.ok) setCart(r.data.cart);
      setBasketRead(r.ok ? "done" : "failed");
    });
    return () => {
      cancelled = true;
    };
  }, [tries]);

  const over = useCallback(() => {
    setCart(null);
    setNotice(t("expired"));
    announce(t("expired"));
    router.refresh();
  }, [t, announce, router]);
  const empty = ticketCount(cart) === 0;
  const choosable = canOrder && basketRead === "done";
  useBasketEnd(endOf(cart), over);

  const mine = useMemo(() => new Set(cart?.subscription?.slug === slug ? seatsIn(cart).map((s) => s.seatKey) : []), [cart, slug]);
  const chosen = useMemo(() => (choosing ? new Set([...mine, choosing]) : mine), [mine, choosing]);
  const states = useMemo(() => {
    const result: Record<string, SeatStatus> = { ...unavailable };
    for (const key of released) delete result[key];
    for (const key of taken) result[key] = "held";
    for (const key of chosen) delete result[key];
    return result;
  }, [unavailable, released, taken, chosen]);

  async function change(call: () => Promise<ApiResult<Cart>>, said: (cart: Cart) => string) {
    setNotice(null);
    clearError();
    await run(async () => {
      const result = await call();
      if (result.ok) {
        setCart(result.data);
        announce(`${said(result.data)} ${basketText(result.data)}`);
      } else if (result.problem.code === "seat_taken") {
        const keys = (result.problem.errors ?? []).map((e) => e.path);
        setTaken((now) => new Set([...now, ...keys]));
        setReleased((now) => new Set([...now].filter((key) => !keys.includes(key))));
      }
      return result;
    });
  }

  async function toggle(key: string) {
    if (pending || !choosable) return;
    const seat = seatsIn(cart).find((s) => mine.has(key) && s.seatKey === key);
    if (seat) return remove(seat);
    setChoosing(key);
    await change(
      () => apiRequest("PUT", "/cart/subscription", { body: { slug, seatKeys: [...mine, key] } }),
      (next) => {
        const added = seatsIn(next).find((s) => s.seatKey === key);
        return added ? t("added", { seat: seatName(added) }) : "";
      },
    );
    setChoosing(null);
  }

  async function remove(seat: CartSeat) {
    if (pending) return;
    await change(
      () => releaseSeat(cart, seat),
      () => {
        if (mine.has(seat.seatKey)) setReleased((now) => new Set(now).add(seat.seatKey));
        return t("removed", { seat: seatName(seat) });
      },
    );
  }

  /** A line of an event the basket still had. */
  async function removePlace({ eventSlug, performanceSlug, ticketTypeId }: CartPlace) {
    if (pending) return;
    await change(
      () => apiRequest("POST", "/cart/places", { body: { eventSlug, performanceSlug, ticketTypeId, quantity: 0 } }),
      () => "",
    );
  }

  async function removeFlex(id: string) {
    if (pending) return;
    await change(
      () => apiRequest("DELETE", "/cart/flex-passes/{id}", { params: { id } }),
      () => "",
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
      {region}
      <SeatMap
        layout={layout}
        locale={locale}
        fallback={fallback}
        title={title}
        states={states}
        selected={chosen}
        seatPrices={seatPrices}
        zoneNotes={Object.fromEntries(layout.zones.map((z) => [z.key, null]))}
        onSeatClick={choosable ? (key) => void toggle(key) : undefined}
      />
      <aside aria-label={t("title")} className="flex flex-col gap-3 self-start rounded-xl border bg-card p-4 lg:sticky lg:top-4">
        <h2 tabIndex={-1} className="font-semibold focus:outline-none">
          {t("title")}
        </h2>
        {basketRead === "failed" && (
          <Alert variant="destructive">
            <AlertDescription className="space-y-2">
              <p>{tCheckout("loadErrorTitle")}</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setBasketRead("busy");
                  setTries((n) => n + 1);
                }}
              >
                {tCheckout("retry")}
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {(error ?? notice) && (
          <Alert variant={error ? "destructive" : undefined}>
            <AlertDescription>{error ?? notice}</AlertDescription>
          </Alert>
        )}
        {empty && <p className="text-sm text-muted-foreground">{t(canOrder ? "subscriptionEmpty" : "subscriptionCannotOrder")}</p>}
        <CartSummary
          cart={cart}
          performanceSlug={null}
          timeZone={timeZone}
          fallback={fallback}
          pending={pending}
          onRemoveSeat={(seat) => void remove(seat)}
          onRemovePlace={(place) => void removePlace(place)}
          onRemoveFlex={(id) => void removeFlex(id)}
        />
      </aside>
      <BasketBar cart={cart} />
    </div>
  );
}
