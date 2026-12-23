"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
import { SeatFinder, type FindResult } from "@/components/public/seat-finder";
import { SeatMap } from "@/components/seating/seat-map";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { Availability } from "@/core/availability";
import type { SeatStatus } from "@/core/events";
import {
  applyChanges,
  createSnapshotBuffer,
  type LiveSeatsMessage,
  parseLiveSeatsMessage,
  type SeatStateSnapshot,
} from "@/core/live-seats";
import type { Locale } from "@/core/locale";
import { resolveText } from "@/core/text";
import { useApiAction } from "@/lib/forms";
import { apiRequest } from "@/lib/api-client";
import { useRoomStream } from "@/lib/live";
import { bestSeats } from "@/seating/best";
import { listSeats, type Layout } from "@/seating/layout";
import { singleSeatRule } from "@/seating/singles";

// The seating plan of a performance as a buyer uses it (design doc 05 §3): a click holds a seat in
// the basket, another click gives it back. The server decides; this only shows the answer. The
// basket's timer starts with the first seat and is never extended.

const noSubscription = () => () => {};

/** The seats of a state map that are not free. */
const notFree = (states: Record<string, SeatStatus>): SeatStateSnapshot["unavailable"] =>
  Object.fromEntries(
    Object.entries(states).filter((entry): entry is [string, Exclude<SeatStatus, "available">] => entry[1] !== "available"),
  );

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
  const { run, pending, error, clearError } = useApiAction({ refresh: false });
  const [cart, setCart] = useState<Cart | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The seats that are not free, kept true by the live updates; the page's own state is only the start.
  const [unavailable, setUnavailable] = useState<SeatStateSnapshot["unavailable"]>(() => notFree(seatStates));
  const [availability, setAvailability] = useState<Availability | null>(null);
  // Better choices, shown after the server refused a seat because it would leave a single seat.
  const [suggested, setSuggested] = useState<ReadonlySet<string>>(new Set());
  // The seat the server advised against: the buyer may still choose it. Drawn with a red ring.
  const [advisedAgainst, setAdvisedAgainst] = useState<string | null>(null);
  // The seats the refused choice would have left alone (the server says which).
  const [advisedLeft, setAdvisedLeft] = useState<readonly string[]>([]);
  const refused = useMemo(() => (advisedAgainst ? new Set([advisedAgainst]) : new Set<string>()), [advisedAgainst]);
  const { announce, region } = useAnnouncer();
  const seatName = useSeatName();
  const basketText = useBasketText();
  // Said when the hall fills up while the buyer is choosing; not every seat others take (too much to hear).
  const heard = useRef<Availability | null>(null);
  const hear = useCallback(
    (next: Availability) => {
      if (next !== heard.current && (next === "all_held" || next === "sold_out")) announce(t(next === "all_held" ? "allHeld" : "soldOut"));
      heard.current = next;
      setAvailability(next);
    },
    [announce, t],
  );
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

  // The basket of this browser, if there is one.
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
      setUnavailable((current) => applyChanges(current, message.changes));
      hear(message.availability);
    },
    [hear],
  );
  // Live messages that come while the whole picture loads wait for it, then go on top (else they are undone).
  const [snapshots] = useState(createSnapshotBuffer<LiveSeatsMessage>);
  // The whole picture from the server: on connecting, and whenever the stream may have missed something.
  const reload = useCallback(async () => {
    const load = snapshots.begin();
    const r = await apiRequest("GET", "/events/{eventSlug}/performances/{performanceSlug}/seat-state", {
      params: { eventSlug, performanceSlug },
    });
    const replay = snapshots.finish(load);
    if (!replay) return;
    if (r.ok) {
      setUnavailable(r.data.unavailable);
      hear(r.data.availability);
    }
    replay.forEach(apply);
  }, [eventSlug, performanceSlug, hear, apply, snapshots]);

  // Live: what other buyers (and staff) do arrives as it happens. EventSource connects again by
  // itself, and "ready" comes on every connect, so nothing in between is missed.
  useRoomStream(`performance:${eventSlug}/${performanceSlug}`, {
    onConnect: () => void reload(),
    onMessage: (data) => {
      const message = parseLiveSeatsMessage(data);
      if (message && snapshots.hear(message)) apply(message);
    },
  });

  // Time is up: the seats are free again, and others may have taken them since: ask the server.
  const over = useCallback(() => {
    setCart(null);
    setNotice(t("expired"));
    announce(t("expired"));
    void reload();
  }, [t, reload, announce]);
  // An empty basket has no timer to run out: the next seat starts a new one.
  const hasTickets = !!cart && cart.seats.length + cart.places.length > 0;
  const left = useCountdown(hasTickets ? cart.expiresAt : null, over);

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

  async function toggle(seatKey: string, allowSingles = false) {
    if (pending || !canOrder) return;
    setNotice(null);
    setSuggested(new Set());
    setAdvisedAgainst(null);
    setAdvisedLeft([]);
    clearError();
    const releasing = mine.has(seatKey);
    if (!releasing) setChoosing((current) => new Set(current).add(seatKey));
    const here = (c: Cart | null) => c?.seats.find((s) => s.seatKey === seatKey && s.performanceSlug === performanceSlug);
    // The seat being released, taken from the basket as it is now, before the request: the answer is the basket without it.
    const released = releasing ? here(cart) : undefined;
    let next: Cart | null = null;
    let taken: string[] = [];
    let single = false;
    // The seats the refused choice would leave alone, by key (the server names them).
    let singles: string[] = [];
    const ok = await run(async () => {
      const result = await apiRequest("POST", releasing ? "/cart/seats/release" : "/cart/seats", {
        body: { eventSlug, performanceSlug, seatKeys: [seatKey], ...(allowSingles ? { allowSingles } : {}) },
      });
      if (result.ok) next = result.data;
      else if (result.problem.code === "seat_taken") taken = (result.problem.errors ?? []).map((e) => e.path);
      else if (result.problem.code === "single_seat") {
        single = true;
        singles = (result.problem.errors ?? []).map((e) => e.path);
      }
      return result;
    });
    if (ok) {
      const after: Cart | null = next;
      setCart(after);
      if (releasing) setUnavailable((current) => applyChanges(current, { [seatKey]: "available" }));
      const seat = releasing ? released : here(after);
      if (seat) announce(`${t(releasing ? "removed" : "added", { seat: seatName(seat) })} ${basketText(after)}`);
    } else if (single && rule) {
      // Where the whole party (the seats in the basket and this one) fits without leaving a seat alone:
      // our own seats count as free, they could be moved.
      const better = new Set(rule.suggest(mine.size + 1, (key) => mine.has(key) || !(key in unavailable), seatKey));
      setAdvisedAgainst(seatKey);
      setAdvisedLeft(singles);
      setSuggested(better);
      // The alert says it in words; a screen reader hears it here.
      announce(
        t(better.size > 0 ? "singleAdvice" : "singleAdviceNone", {
          seat: seatNameOf(seatKey),
          left: singles.map(seatNameOf).join(", "),
        }),
      );
    } else if (taken.length > 0) {
      setUnavailable((current) => applyChanges(current, Object.fromEntries(taken.map((key) => [key, "held" as const]))));
    }
    setChoosing((current) => {
      const rest = new Set(current);
      rest.delete(seatKey);
      return rest;
    });
  }

  // The best free seats side by side (see SeatFinder), asked for all at once: the server gives all or none.
  async function find(count: number, zone: string | null): Promise<FindResult> {
    if (pending || !canOrder) return "error";
    setNotice(null);
    setSuggested(new Set());
    setAdvisedAgainst(null);
    setAdvisedLeft([]);
    clearError();
    const keys = bestSeats(layout, count, (key) => !(key in unavailable) && !chosen.has(key), zone ?? undefined);
    if (!keys) {
      setNotice(t("find.none", { count }));
      announce(t("find.none", { count }));
      return "none";
    }
    let next: Cart | null = null;
    let taken: string[] = [];
    const ok = await run(async () => {
      const result = await apiRequest("POST", "/cart/seats", { body: { eventSlug, performanceSlug, seatKeys: keys } });
      if (result.ok) next = result.data;
      else if (result.problem.code === "seat_taken") taken = (result.problem.errors ?? []).map((e) => e.path);
      return result;
    });
    if (ok) {
      // As Cart | null: the assignment in the callback is not seen by TypeScript, which would keep `null`.
      const after = next as Cart | null;
      setCart(after);
      const found = (after?.seats ?? []).filter((s) => s.performanceSlug === performanceSlug && keys.includes(s.seatKey));
      announce(`${t("added", { seat: found.map(seatName).join(", ") })} ${basketText(after)}`);
      return "found";
    }
    if (taken.length > 0) {
      setUnavailable((current) => applyChanges(current, Object.fromEntries(taken.map((key) => [key, "held" as const]))));
    }
    return "error";
  }

  async function remove(seat: CartSeat) {
    if (pending) return;
    setNotice(null);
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
      if (seat.performanceSlug === performanceSlug) setUnavailable((current) => applyChanges(current, { [seat.seatKey]: "available" }));
      announce(`${t("removed", { seat: seatName(seat) })} ${basketText(after)}`);
    }
  }

  async function removePlace(place: CartPlace) {
    if (pending) return;
    setNotice(null);
    let next: Cart | null = null;
    const ok = await run(async () => {
      const result = await apiRequest("POST", "/cart/places", {
        body: { eventSlug: place.eventSlug, performanceSlug: place.performanceSlug, ticketTypeId: place.ticketTypeId, quantity: 0 },
      });
      if (result.ok) next = result.data;
      return result;
    });
    if (ok) {
      const after: Cart | null = next;
      setCart(after);
      announce(basketText(after));
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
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
          onSeatClick={canOrder ? (key) => void toggle(key, key === advisedAgainst) : undefined}
          actions={canFind ? <SeatFinder zones={finderZones} pending={pending} onFind={(count, zone) => find(count, zone)} /> : undefined}
        />
      ) : (
        <div
          aria-hidden
          className="max-h-[70vh] w-full rounded-md border bg-card"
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
                })}
              </p>
              <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => void toggle(advisedAgainst, true)}>
                {t("chooseAnyway")}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {!advisedAgainst && (error ?? notice) && (
          <Alert variant={error ? "destructive" : undefined}>
            <AlertDescription>{error ?? notice}</AlertDescription>
          </Alert>
        )}

        {/* The panel is always there: empty, it says how to start and shows a grayed out order button. */}
        {(!cart || cart.seats.length + cart.places.length === 0) && (
          <p className="text-sm text-muted-foreground">{canOrder ? t("empty") : t("cannotOrder")}</p>
        )}
        <CartSummary
          cart={cart}
          eventSlug={eventSlug}
          left={left}
          performanceSlug={performanceSlug}
          timeZone={timeZone}
          fallback={fallback}
          pending={pending}
          onRemoveSeat={(seat) => void remove(seat)}
          onRemovePlace={(place) => void removePlace(place)}
        />
      </aside>
      <BasketBar cart={cart} left={left} eventSlug={eventSlug} />
    </div>
  );
}
