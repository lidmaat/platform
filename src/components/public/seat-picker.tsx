"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { releaseSeat, useAnnouncer, useBasket } from "@/components/public/use-basket";
import {
  BasketBar,
  CartSummary,
  type Cart,
  type CartPlace,
  type CartSeat,
  useBasketText,
  useSeatName,
} from "@/components/public/cart-summary";
import { SeatFinder, type FindResult } from "@/components/public/seat-finder";
import { SeatMap } from "@/components/seating/seat-map";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { SeatStatus } from "@/core/events";
import { applyChanges, type LiveSeatsMessage, type SeatStateSnapshot } from "@/core/live-seats";
import type { Locale } from "@/core/locale";
import { resolveText } from "@/core/text";
import type { Problem } from "@/core/errors";
import { apiRequest } from "@/lib/api-client";
import { bestSeats } from "@/seating/best";
import { listSeats, type Layout } from "@/seating/layout";
import { singleSeatRule } from "@/seating/singles";
import { BusyButton } from "@/components/common/busy-button";

// The seating plan of a performance as a buyer uses it (design doc 05 §3): a click holds a seat in
// the basket, another click gives it back. The server decides; this only shows the answer. The
// basket's timer starts with the first seat and is never extended.

const noSubscription = () => () => {};

/** The seats of a state map that are not free. */
const notFree = (states: Record<string, SeatStatus>): SeatStateSnapshot["unavailable"] =>
  Object.fromEntries(
    Object.entries(states).filter((entry): entry is [string, Exclude<SeatStatus, "available">] => entry[1] !== "available"),
  );

/** The seats a refusal is about, by key. */
const pathsOf = (problem: Problem) => (problem.errors ?? []).map((e) => e.path);

export function SeatPicker({
  eventSlug,
  performanceSlug,
  layout,
  seatStates,
  locale,
  fallback,
  title,
  timeZone,
  canOrder,
  preventSingleSeats,
  zonePrices,
  seatPrices,
}: {
  eventSlug: string;
  performanceSlug: string;
  layout: Layout;
  /** The state of every seat when the page was made; live updates take over from there. */
  seatStates: Record<string, SeatStatus>;
  locale: Locale;
  fallback: Locale;
  title: string;
  timeZone: string;
  /** False when this performance cannot be ordered now (the plan is then only shown). */
  canOrder: boolean;
  /** "No single seats": a refused choice points out better ones. */
  preventSingleSeats: boolean;
  /** The price of each zone ("vanaf € 12"), in the "choose seats for me" dialog: the buyer sees what a zone costs before choosing. */
  zonePrices: Record<string, string>;
  /**
   * What a seat costs when held, per zone ("" for seats without one; null = free, "unavailable" = not
   * for sale): shown when hovering over a seat. The page computes it like the server does when holding.
   */
  seatPrices: Record<string, number | null | "unavailable">;
}) {
  const inBrowser = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  const t = useTranslations("public.cart");
  const tPublic = useTranslations("public");
  const format = useFormatter();
  // The seats that are not free, kept true by the live updates; the page's own state is only the start.
  const [unavailable, setUnavailable] = useState<SeatStateSnapshot["unavailable"]>(() => notFree(seatStates));
  // Better choices, shown after the server refused a seat because it would leave a single seat.
  const [suggested, setSuggested] = useState<ReadonlySet<string>>(new Set());
  // The seat the server advised against: the buyer may still choose it. Drawn with a red ring.
  const [advisedAgainst, setAdvisedAgainst] = useState<string | null>(null);
  // The seats the refused choice would have left alone (the server says which).
  const [advisedLeft, setAdvisedLeft] = useState<readonly string[]>([]);
  // The nearest better choice, said in words: the dashed seats of the plan cannot be heard.
  const [advisedBetter, setAdvisedBetter] = useState<readonly string[]>([]);
  const refused = useMemo(() => (advisedAgainst ? new Set([advisedAgainst]) : new Set<string>()), [advisedAgainst]);
  const { announce, region } = useAnnouncer();
  const seatName = useSeatName();
  const basketText = useBasketText();
  const { basket, cart, setCart, empty, notice, setNotice, availability, ask, removeFlex, pending, error, clearError } = useBasket({
    eventSlug,
    performanceSlug,
    allHeldText: t("allHeld"),
    soldOutText: t("soldOut"),
    announce,
    onSnapshot: useCallback((snapshot: SeatStateSnapshot) => setUnavailable(snapshot.unavailable), []),
    onMessage: useCallback((message: LiveSeatsMessage) => setUnavailable((current) => applyChanges(current, message.changes)), []),
  });
  const rule = useMemo(() => (preventSingleSeats ? singleSeatRule(layout) : null), [preventSingleSeats, layout]);
  // A seat of the plan by its key, to name it ("Row F, seat 12") in messages.
  const seatsByKey = useMemo(() => new Map(listSeats(layout).map((s) => [s.key, s])), [layout]);
  const seatNameOf = useCallback(
    (key: string) => {
      const seat = seatsByKey.get(key);
      return seat ? seatName(seat) : key;
    },
    [seatsByKey, seatName],
  );
  // The legend of the plan names the zones only (null note): what a seat costs is on hover over a seat
  // and in the price table below the plan.
  const zoneNamesOnly = useMemo(() => Object.fromEntries(layout.zones.map((z) => [z.key, null])), [layout.zones]);
  // The zones of the "choose seats for me" dialog, named as the buyer reads them, with their price.
  const finderZones = useMemo(
    () =>
      layout.zones.map((z) => ({
        key: z.key,
        name: zonePrices[z.key] ? `${resolveText(z.name, locale, fallback)} (${zonePrices[z.key]})` : resolveText(z.name, locale, fallback),
      })),
    [layout.zones, zonePrices, locale, fallback],
  );
  // The finder works on rows only (a table suits a party only if the buyer judges it).
  const canFind = canOrder && layout.sections.some((section) => section.groups.some((group) => group.kind === "row"));
  // The price of a seat per zone as text, for hovering over a seat on the plan.
  const seatPriceLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const [zone, value] of Object.entries(seatPrices)) {
      labels[zone] =
        value === "unavailable"
          ? tPublic("notForSale")
          : value === null
            ? tPublic("free")
            : format.number(value / 100, { style: "currency", currency: "EUR" });
    }
    return labels;
  }, [seatPrices, tPublic, format]);

  const mine = useMemo(
    () =>
      new Set((cart?.seats ?? []).filter((s) => s.eventSlug === eventSlug && s.performanceSlug === performanceSlug).map((s) => s.seatKey)),
    [cart, eventSlug, performanceSlug],
  );
  // Seats just clicked, until the server has answered. The live update that says "reserved" can come
  // before that answer, so a seat we are asking for is shown as chosen right away, not as someone's.
  const [choosing, setChoosing] = useState<ReadonlySet<string>>(new Set());
  const chosen = useMemo(() => new Set([...mine, ...choosing]), [mine, choosing]);
  // Our own seats count as free for the map (they are drawn as chosen).
  const states = useMemo(() => {
    const result: Record<string, SeatStatus> = { ...unavailable };
    for (const key of chosen) delete result[key];
    return result;
  }, [unavailable, chosen]);

  /** Clears what was said about the last choice. */
  function startOver() {
    setNotice(null);
    setSuggested(new Set());
    setAdvisedAgainst(null);
    setAdvisedLeft([]);
    setAdvisedBetter([]);
    clearError();
  }

  const markHeld = (keys: string[]) =>
    setUnavailable((current) => applyChanges(current, Object.fromEntries(keys.map((key) => [key, "held" as const]))));

  async function toggle(seatKey: string, allowSingles = false) {
    if (pending || !canOrder) return;
    startOver();
    const releasing = mine.has(seatKey);
    if (!releasing) setChoosing((current) => new Set(current).add(seatKey));
    const here = (c: Cart | null) => c?.seats.find((s) => s.seatKey === seatKey && s.performanceSlug === performanceSlug);
    // The seat being released, taken from the basket as it is now, before the request: the answer is the basket without it.
    const released = releasing ? here(cart) : undefined;
    const result = await ask(() =>
      apiRequest("POST", releasing ? "/cart/seats/release" : "/cart/seats", {
        body: { eventSlug, performanceSlug, seatKeys: [seatKey], ...(allowSingles ? { allowSingles } : {}) },
      }),
    );
    if (result?.ok) {
      setCart(result.data);
      if (releasing) setUnavailable((current) => applyChanges(current, { [seatKey]: "available" }));
      const seat = releasing ? released : here(result.data);
      if (seat) announce(`${t(releasing ? "removed" : "added", { seat: seatName(seat) })} ${basketText(result.data)}`);
    } else if (result?.problem.code === "single_seat" && rule) {
      // The seats the refused choice would leave alone, by key (the server names them).
      const singles = pathsOf(result.problem);
      // Where the whole party (the seats in the basket and this one) fits without leaving a seat alone:
      // our own seats count as free, they could be moved.
      const canTake = (key: string) => mine.has(key) || !(key in unavailable);
      const better = new Set(rule.suggest(mine.size + 1, canTake, seatKey));
      // Next to the seats already chosen if there are any, and without naming those again.
      const nearest = rule.suggest(mine.size + 1, canTake, [...mine][0] ?? seatKey, 1).filter((key) => !mine.has(key));
      setAdvisedAgainst(seatKey);
      setAdvisedLeft(singles);
      setSuggested(better);
      setAdvisedBetter(nearest);
      // The alert says it in words; a screen reader hears it here.
      announce(
        t(better.size > 0 ? "singleAdvice" : "singleAdviceNone", {
          seat: seatNameOf(seatKey),
          left: singles.map(seatNameOf).join(", "),
          better: nearest.map(seatNameOf).join(", "),
        }),
      );
    } else if (result?.problem.code === "seat_taken") markHeld(pathsOf(result.problem));
    setChoosing((current) => {
      const rest = new Set(current);
      rest.delete(seatKey);
      return rest;
    });
  }

  // The best free seats side by side (see SeatFinder), asked for all at once: the server gives all or none.
  async function find(count: number, zone: string | null): Promise<FindResult> {
    if (pending || !canOrder) return "error";
    startOver();
    const keys = bestSeats(layout, count, (key) => !(key in unavailable) && !chosen.has(key), zone ?? undefined);
    if (!keys) {
      setNotice(t("find.none", { count }));
      announce(t("find.none", { count }));
      return "none";
    }
    const result = await ask(() => apiRequest("POST", "/cart/seats", { body: { eventSlug, performanceSlug, seatKeys: keys } }));
    if (result?.ok) {
      setCart(result.data);
      const found = result.data.seats.filter((s) => s.performanceSlug === performanceSlug && keys.includes(s.seatKey));
      announce(`${t("added", { seat: found.map(seatName).join(", ") })} ${basketText(result.data)}`);
      return "found";
    }
    if (result?.problem.code === "seat_taken") markHeld(pathsOf(result.problem));
    return "error";
  }

  async function remove(seat: CartSeat) {
    if (pending) return;
    startOver();
    const result = await ask(() => releaseSeat(cart, seat));
    if (result?.ok) {
      setCart(result.data);
      if (seat.performanceSlug === performanceSlug) setUnavailable((current) => applyChanges(current, { [seat.seatKey]: "available" }));
      announce(`${t("removed", { seat: seatName(seat) })} ${basketText(result.data)}`);
    }
  }

  async function removePlace(place: CartPlace) {
    if (pending) return;
    startOver();
    const result = await ask(() =>
      apiRequest("POST", "/cart/places", {
        body: { eventSlug: place.eventSlug, performanceSlug: place.performanceSlug, ticketTypeId: place.ticketTypeId, quantity: 0 },
      }),
    );
    if (result?.ok) {
      setCart(result.data);
      announce(basketText(result.data));
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      {region}
      {/* Drawn in the browser only: a big hall is a few hundred kB of svg and the main cost of this page on
          the server, at the moment a sale opens (scripts/load). It cannot be used before it hydrates anyway. */}
      {inBrowser ? (
        <SeatMap
          layout={layout}
          locale={locale}
          fallback={fallback}
          title={title}
          states={states}
          selected={chosen}
          suggested={suggested}
          refused={refused}
          showZones={layout.zones.length > 0}
          zoneNotes={zoneNamesOnly}
          seatPrices={seatPriceLabels}
          forBuyer
          onSeatClick={canOrder ? (key) => void toggle(key, key === advisedAgainst) : undefined}
          actions={canFind ? <SeatFinder zones={finderZones} pending={pending} onFind={(count, zone) => find(count, zone)} /> : undefined}
        />
      ) : (
        <div
          aria-hidden
          className="max-h-[70vh] w-full rounded-xl border bg-card"
          style={{ aspectRatio: `${layout.width} / ${layout.height}` }}
        />
      )}

      <aside aria-label={t("title")} className="flex flex-col gap-3 self-start rounded-xl border bg-card p-4 lg:sticky lg:top-4">
        {/* tabIndex: the focus comes here when the last ticket is removed. */}
        <h2 tabIndex={-1} className="font-semibold focus:outline-none">
          {t("title")}
        </h2>

        {canOrder && (availability === "all_held" || availability === "sold_out") && (
          <Alert>
            <AlertDescription>{availability === "all_held" ? t("allHeld") : t("soldOut")}</AlertDescription>
          </Alert>
        )}

        {advisedAgainst && (
          <Alert variant="destructive">
            <AlertDescription className="space-y-2">
              <p>
                {t(suggested.size > 0 ? "singleAdvice" : "singleAdviceNone", {
                  seat: seatNameOf(advisedAgainst),
                  left: advisedLeft.map(seatNameOf).join(", "),
                  better: advisedBetter.map(seatNameOf).join(", "),
                })}
              </p>
              <BusyButton type="button" size="sm" variant="outline" pending={pending} onClick={() => void toggle(advisedAgainst, true)}>
                {t("chooseAnyway")}
              </BusyButton>
            </AlertDescription>
          </Alert>
        )}

        {basket.alert}
        {!advisedAgainst && (error ?? notice) && (
          <Alert variant={error ? "destructive" : undefined}>
            <AlertDescription>{error ?? notice}</AlertDescription>
          </Alert>
        )}

        {/* The panel is always there: empty, it says how to start and shows a grayed out order button. */}
        {empty && <p className="text-sm text-muted-foreground">{canOrder ? t("empty") : t("cannotOrder")}</p>}
        <CartSummary
          cart={cart}
          performanceSlug={performanceSlug}
          timeZone={timeZone}
          fallback={fallback}
          pending={pending}
          onRemoveSeat={(seat) => void remove(seat)}
          onRemoveFlex={(id) => void removeFlex(id)}
          onRemovePlace={(place) => void removePlace(place)}
        />
      </aside>
      <BasketBar cart={cart} />
    </div>
  );
}
