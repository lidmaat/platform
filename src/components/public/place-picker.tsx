"use client";

import { MinusIcon, PlusIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAnnouncer } from "@/components/public/announcer";
import {
  BasketBar,
  CartSummary,
  type Cart,
  type CartPlace,
  type CartSeat,
  useBasketText,
  useCountdown,
  useSeatName,
} from "@/components/public/cart-summary";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { Availability } from "@/core/availability";
import { createSnapshotBuffer, type LiveSeatsMessage, parseLiveSeatsMessage } from "@/core/live-seats";
import type { Locale } from "@/core/locale";
import { resolveText, type LocalizedText } from "@/core/text";
import { apiRequest } from "@/lib/api-client";
import { useRoomStream } from "@/lib/live";
import { useApiAction } from "@/lib/forms";

// Places without a seat (free seating, design doc 05 §3): the buyer says how many of each ticket type
// they want, and the server holds that many in the basket. The count of places left is live.

export type PlaceTicketType = { id: string; name: LocalizedText; priceCents: number | null; maxPerOrder: number | null };

export function PlacePicker({
  eventSlug,
  performanceSlug,
  ticketTypes,
  freePlaces: initialFree,
  ticketLimit,
  locale,
  fallback,
  timeZone,
  canOrder,
}: {
  eventSlug: string;
  performanceSlug: string;
  ticketTypes: PlaceTicketType[];
  /** Places left when the page was made; live updates take over from there. */
  freePlaces: number;
  /** The most tickets one order may hold. */
  ticketLimit: number;
  locale: Locale;
  fallback: Locale;
  timeZone: string;
  canOrder: boolean;
}) {
  const t = useTranslations("public.cart");
  const tp = useTranslations("public.places");
  const format = useFormatter();
  const { announce, region } = useAnnouncer();
  const seatName = useSeatName();
  const basketText = useBasketText();
  const { run, pending, error, clearError } = useApiAction({ refresh: false });
  const [cart, setCart] = useState<Cart | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [freePlaces, setFreePlaces] = useState(initialFree);
  const [availability, setAvailability] = useState<Availability | null>(null);
  // Said when no places are left while the buyer is choosing; not every change others make.
  const heard = useRef<Availability | null>(null);
  const hear = useCallback(
    (next: Availability) => {
      if (next !== heard.current && (next === "all_held" || next === "sold_out")) announce(tp(next === "all_held" ? "allHeld" : "soldOut"));
      heard.current = next;
      setAvailability(next);
    },
    [announce, tp],
  );

  useEffect(() => {
    let cancelled = false;
    void apiRequest("GET", "/cart").then((r) => {
      if (!cancelled && r.ok) setCart(r.data.cart);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const apply = useCallback(
    (message: LiveSeatsMessage) => {
      if (typeof message.freePlaces === "number") setFreePlaces(message.freePlaces);
      hear(message.availability);
    },
    [hear],
  );
  // Live messages that come while the whole picture loads wait for it, then go on top (else they are undone).
  const [snapshots] = useState(createSnapshotBuffer<LiveSeatsMessage>);
  const reload = useCallback(async () => {
    const load = snapshots.begin();
    const r = await apiRequest("GET", "/events/{eventSlug}/performances/{performanceSlug}/seat-state", {
      params: { eventSlug, performanceSlug },
    });
    const replay = snapshots.finish(load);
    if (!replay) return;
    if (r.ok) {
      if (r.data.freePlaces !== null) setFreePlaces(r.data.freePlaces);
      hear(r.data.availability);
    }
    replay.forEach(apply);
  }, [eventSlug, performanceSlug, hear, apply, snapshots]);

  // Live: other buyers' baskets change what is left. "ready" comes on every (re)connect.
  useRoomStream(`performance:${eventSlug}/${performanceSlug}`, {
    onConnect: () => void reload(),
    onMessage: (data) => {
      const message = parseLiveSeatsMessage(data);
      if (message && snapshots.hear(message)) apply(message);
    },
  });

  const over = useCallback(() => {
    setCart(null);
    setNotice(t("expired"));
    announce(t("expired"));
    void reload();
  }, [t, reload, announce]);
  // An empty basket has no timer to run out: the next choice starts a new one.
  const hasTickets = !!cart && cart.seats.length + cart.places.length > 0;
  const left = useCountdown(hasTickets ? cart.expiresAt : null, over);

  const mine = useMemo(() => {
    const result = new Map<string, number>();
    for (const p of cart?.places ?? []) if (p.performanceSlug === performanceSlug) result.set(p.ticketTypeId, p.quantity);
    return result;
  }, [cart, performanceSlug]);
  const inBasket = (cart?.seats.length ?? 0) + (cart?.places.reduce((n, p) => n + p.quantity, 0) ?? 0);

  async function change(ticketTypeId: string, quantity: number, slug = performanceSlug) {
    if (pending || !canOrder) return;
    setNotice(null);
    clearError();
    let next: Cart | null = null;
    const ok = await run(async () => {
      const result = await apiRequest("POST", "/cart/places", { body: { eventSlug, performanceSlug: slug, ticketTypeId, quantity } });
      if (result.ok) next = result.data;
      return result;
    });
    if (ok) {
      const after: Cart | null = next;
      setCart(after);
      announce(basketText(after));
    } else void reload();
  }

  async function removeSeat(seat: CartSeat) {
    if (pending) return;
    let next: Cart | null = null;
    const ok = await run(async () => {
      const result = await apiRequest("POST", "/cart/seats/release", {
        body: { eventSlug: seat.eventSlug, performanceSlug: seat.performanceSlug, seatKeys: [seat.seatKey] },
      });
      if (result.ok) next = result.data;
      return result;
    });
    if (ok) {
      const after: Cart | null = next;
      setCart(after);
      announce(`${t("removed", { seat: seatName(seat) })} ${basketText(after)}`);
    }
  }

  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: "EUR" });
  const empty = !cart || cart.seats.length + cart.places.length === 0;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="space-y-3">
        {region}
        <p className="text-sm text-muted-foreground">
          {freePlaces > 0 ? tp("left", { count: freePlaces }) : availability === "all_held" ? tp("allHeld") : tp("soldOut")}
        </p>
        <ul className="divide-y rounded-xl border bg-card">
          {ticketTypes.map((type) => {
            const quantity = mine.get(type.id) ?? 0;
            const name = resolveText(type.name, locale, fallback);
            const canAdd =
              canOrder &&
              !pending &&
              freePlaces > 0 &&
              inBasket < ticketLimit &&
              (type.maxPerOrder === null || quantity < type.maxPerOrder);
            return (
              <li key={type.id} className="flex items-center justify-between gap-3 p-3">
                <span>
                  <span className="block font-medium">{name}</span>
                  <span className="text-sm text-muted-foreground">{type.priceCents === null ? tp("free") : euros(type.priceCents)}</span>
                </span>
                <span className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    disabled={!canOrder || pending || quantity === 0}
                    aria-label={tp("less", { ticket: name })}
                    onClick={() => void change(type.id, quantity - 1)}
                  >
                    <MinusIcon />
                  </Button>
                  <span className="w-6 text-center tabular-nums">
                    <span className="sr-only">{tp("quantity", { ticket: name })} </span>
                    {quantity}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    disabled={!canAdd}
                    aria-label={tp("more", { ticket: name })}
                    onClick={() => void change(type.id, quantity + 1)}
                  >
                    <PlusIcon />
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      <aside aria-label={t("title")} className="space-y-3 self-start rounded-xl border bg-card p-4 lg:sticky lg:top-4">
        {/* tabIndex: the focus comes here when the last ticket is removed. */}
        <h2 tabIndex={-1} className="font-semibold focus:outline-none">
          {t("title")}
        </h2>
        {(error ?? notice) && (
          <Alert variant={error ? "destructive" : undefined}>
            <AlertDescription>{error ?? notice}</AlertDescription>
          </Alert>
        )}
        {/* The panel is always there: empty, it says how to start and shows a grayed out order button. */}
        {empty && <p className="text-sm text-muted-foreground">{canOrder ? tp("empty") : t("cannotOrder")}</p>}
        <CartSummary
          cart={cart}
          eventSlug={eventSlug}
          left={left}
          performanceSlug={performanceSlug}
          timeZone={timeZone}
          fallback={fallback}
          pending={pending}
          onRemoveSeat={(seat) => void removeSeat(seat)}
          onRemovePlace={(place: CartPlace) => void change(place.ticketTypeId, 0, place.performanceSlug)}
        />
      </aside>
      <BasketBar cart={cart} left={left} eventSlug={eventSlug} />
    </div>
  );
}
