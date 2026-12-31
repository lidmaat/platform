"use client";

import { MinusIcon, PlusIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useMemo, useState } from "react";
import { releaseSeat, useAnnouncer, useBasket } from "@/components/public/use-basket";
import {
  BasketBar,
  CartSummary,
  type CartPlace,
  type CartSeat,
  ticketCount,
  useBasketText,
  useSeatName,
} from "@/components/public/cart-summary";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { type EarlyInfo, earlyText, type EntryTimes, entryText, type PassDate, passText } from "@/core/events";
import type { Locale } from "@/core/locale";
import { resolveText, type LocalizedText } from "@/core/text";
import { apiRequest } from "@/lib/api-client";

// Places without a seat (free seating, design doc 05 §3): the buyer says how many of each ticket type
// they want, and the server holds that many in the basket. The count of places left is live.

/** Not `disabled`: that takes the focus away from who presses the button with the keyboard. */
const HELD_BACK = "aria-disabled:cursor-default aria-disabled:opacity-50";

export type PlaceTicketType = {
  id: string;
  name: LocalizedText;
  priceCents: number | null;
  early: EarlyInfo | null;
  persons: number;
  maxPerOrder: number | null;
  visits: number | null;
  passDates: PassDate[] | null;
} & EntryTimes;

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
  /** Places left when the page was made (null = unlimited); live updates take over from there. */
  freePlaces: number | null;
  /** The most tickets one order may hold. */
  ticketLimit: number;
  locale: Locale;
  fallback: Locale;
  timeZone: string;
  canOrder: boolean;
}) {
  const t = useTranslations("public.cart");
  const tp = useTranslations("public.places");
  const tPublic = useTranslations("public");
  const tEntry = useTranslations("public.entry");
  const tEarly = useTranslations("public.early");
  const format = useFormatter();
  const { announce, region } = useAnnouncer();
  const seatName = useSeatName();
  const basketText = useBasketText();
  const [freePlaces, setFreePlaces] = useState(initialFree);
  // Other buyers' baskets change what is left.
  const update = useCallback(({ freePlaces: free }: { freePlaces?: number | null }) => {
    if (free !== undefined) setFreePlaces(free);
  }, []);
  const { basket, cart, setCart, empty, notice, setNotice, availability, reload, ask, removeFlex, pending, error, clearError } = useBasket({
    eventSlug,
    performanceSlug,
    allHeldText: tp("allHeld"),
    soldOutText: tp("soldOut"),
    announce,
    onSnapshot: update,
    onMessage: update,
  });

  // A pass is one line in the basket, whatever date's page it was chosen on.
  const mine = useMemo(() => {
    const result = new Map<string, number>();
    for (const p of cart?.places ?? []) if (p.passDates || p.performanceSlug === performanceSlug) result.set(p.ticketTypeId, p.quantity);
    return result;
  }, [cart, performanceSlug]);
  const inBasket = ticketCount(cart);

  async function change(ticketTypeId: string, quantity: number, date = { eventSlug, performanceSlug }) {
    // Going back is always possible, also once the sale is over.
    if (pending || (!canOrder && quantity > 0)) return;
    setNotice(null);
    clearError();
    const result = await ask(() => apiRequest("POST", "/cart/places", { body: { ...date, ticketTypeId, quantity } }));
    if (result?.ok) {
      setCart(result.data);
      announce(basketText(result.data));
    } else void reload();
  }

  async function removeSeat(seat: CartSeat) {
    if (pending) return;
    const result = await ask(() => releaseSeat(cart, seat));
    if (result?.ok) {
      setCart(result.data);
      announce(`${t("removed", { seat: seatName(seat) })} ${basketText(result.data)}`);
    }
  }

  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: "EUR" });

  return (
    <div className="grid gap-x-6 gap-y-3 lg:grid-cols-[minmax(0,1fr)_20rem]">
      {region}
      <p className="text-sm text-muted-foreground lg:col-span-2">
        {!canOrder
          ? t("cannotOrder")
          : freePlaces === null
            ? tp("unlimited")
            : freePlaces > 0
              ? tp("left", { count: freePlaces })
              : availability === "all_held"
                ? tp("allHeld")
                : tp("soldOut")}
      </p>
      <div>
        <ul className="divide-y rounded-xl border bg-card">
          {ticketTypes.map((type) => {
            const quantity = mine.get(type.id) ?? 0;
            const name = resolveText(type.name, locale, fallback);
            const entry = type.passDates ? passText(type.passDates, format, tEntry, timeZone) : entryText(type, tEntry);
            const canAdd =
              canOrder &&
              basket.ready &&
              !pending &&
              (type.visits !== null || freePlaces === null || freePlaces >= type.persons) &&
              inBasket + type.persons <= ticketLimit &&
              (type.maxPerOrder === null || quantity < type.maxPerOrder);
            return (
              <li key={type.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <span>
                  <span className="block font-medium">{name}</span>
                  {type.visits && <span className="block text-sm">{tPublic("visitsHint", { count: type.visits })}</span>}
                  {entry && <span className="block text-sm">{entry}</span>}
                  <span className="block text-sm text-muted-foreground">
                    {type.priceCents === null ? tp("free") : euros(type.priceCents)}
                    {type.persons > 1 && ` · ${tPublic("persons", { count: type.persons })}`}
                  </span>
                  {type.early && (
                    <span className="block text-sm text-muted-foreground">
                      {earlyText(type.early, euros(type.early.regularCents), format, tEarly, timeZone)}
                    </span>
                  )}
                </span>
                <span className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-disabled={pending || quantity === 0}
                    className={`size-11 ${HELD_BACK}`}
                    aria-label={tp("less", { ticket: name })}
                    onClick={() => quantity > 0 && void change(type.id, canOrder ? quantity - 1 : 0)}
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
                    aria-disabled={!canAdd}
                    className={`size-11 ${HELD_BACK}`}
                    aria-label={tp("more", { ticket: name })}
                    onClick={() => canAdd && void change(type.id, quantity + 1)}
                  >
                    <PlusIcon />
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      <aside aria-label={t("title")} className="space-y-3 self-start max-lg:mt-3 rounded-xl border bg-card p-4 lg:sticky lg:top-4">
        {/* tabIndex: the focus comes here when the last ticket is removed. */}
        <h2 tabIndex={-1} className="font-semibold focus:outline-none">
          {t("title")}
        </h2>
        {basket.alert}
        {(error ?? notice) && (
          <Alert variant={error ? "destructive" : undefined}>
            <AlertDescription>{error ?? notice}</AlertDescription>
          </Alert>
        )}
        {/* The panel is always there: empty, it says how to start and shows a grayed out order button. */}
        {empty && <p className="text-sm text-muted-foreground">{canOrder ? tp("empty") : t("cannotOrder")}</p>}
        <CartSummary
          cart={cart}
          performanceSlug={performanceSlug}
          timeZone={timeZone}
          fallback={fallback}
          pending={pending}
          onRemoveSeat={(seat) => void removeSeat(seat)}
          onRemoveFlex={(id) => void removeFlex(id)}
          onRemovePlace={(place: CartPlace) =>
            void change(place.ticketTypeId, 0, { eventSlug: place.eventSlug, performanceSlug: place.performanceSlug })
          }
        />
      </aside>
      <BasketBar cart={cart} />
    </div>
  );
}
