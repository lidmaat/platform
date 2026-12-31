"use client";

import { useTranslations } from "next-intl";
import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from "react";
import { type Cart, type CartSeat, endOf, ticketCount, useBasketEnd } from "@/components/public/cart-summary";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { Availability } from "@/core/availability";
import { createSnapshotBuffer, type LiveSeatsMessage, parseLiveSeatsMessage, type SeatStateSnapshot } from "@/core/live-seats";
import { type ApiResult, apiRequest } from "@/lib/api-client";
import { useApiAction } from "@/lib/forms";
import { useRoomStream } from "@/lib/live";

// What a screen reader should hear after something changed that the buyer cannot see happen: a seat
// added to the basket, the time running out, the hall filling up. One region that stays on the page
// (a region mounted together with its text is often not read), polite: it waits for a pause.

/** `announce(text)` says `text`; `region` must be rendered once, anywhere on the page. */
export function useAnnouncer() {
  const [said, setSaid] = useState({ text: "", count: 0 });
  // The same text twice is still read twice: every other time it ends in a no-break space.
  const announce = useCallback((text: string) => setSaid(({ count }) => ({ text, count: count + 1 })), []);
  const region = (
    <p role="status" aria-live="polite" aria-atomic className="sr-only">
      {said.text}
      {said.count % 2 ? " " : ""}
    </p>
  );
  return { announce, region };
}

/**
 * Reads the basket this browser has into `setCart`. `ready` once it is known: a choice that sends the whole new number or
 * all the seats must wait for it, or it lets go of what was there. `alert` says that it failed, with a way to try again.
 */
export function useBasketRead(setCart: Dispatch<SetStateAction<Cart | null>>) {
  const t = useTranslations("public.checkout");
  const [state, setState] = useState<"busy" | "failed" | "ready">("busy");
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void apiRequest("GET", "/cart").then((r) => {
      if (cancelled) return;
      // Something chosen before this answer came is newer.
      if (r.ok) setCart((current) => current ?? r.data.cart);
      setState(r.ok ? "ready" : "failed");
    });
    return () => {
      cancelled = true;
    };
  }, [tries, setCart]);
  const alert = state === "failed" && (
    <Alert variant="destructive">
      <AlertDescription className="space-y-2">
        <p>{t("loadErrorTitle")}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setState("busy");
            setTries((n) => n + 1);
          }}
        >
          {t("retry")}
        </Button>
      </AlertDescription>
    </Alert>
  );
  return { ready: state === "ready", alert };
}

/** Gives one seat of the basket back; one of a subscription on all its dates. */
export function releaseSeat(cart: Cart | null, { eventSlug, performanceSlug, seatKey }: CartSeat): Promise<ApiResult<Cart>> {
  if (!cart?.subscription) return apiRequest("POST", "/cart/seats/release", { body: { eventSlug, performanceSlug, seatKeys: [seatKey] } });
  const { slug, seats } = cart.subscription;
  return apiRequest("PUT", "/cart/subscription", {
    body: { slug, seatKeys: seats.map((s) => s.seatKey).filter((key) => key !== seatKey) },
  });
}

/**
 * What choosing seats and choosing places have in common: the basket of this browser with its timer, and how the
 * performance stands, kept true by the live updates. `onSnapshot` and `onMessage` (keep them stable) take what is the
 * picker's own from the whole picture and from a live change.
 */
export function useBasket({
  eventSlug,
  performanceSlug,
  allHeldText,
  soldOutText,
  announce,
  onSnapshot,
  onMessage,
}: {
  eventSlug: string;
  performanceSlug: string;
  /** Said when nothing is left while the buyer is choosing. */
  allHeldText: string;
  soldOutText: string;
  announce: (text: string) => void;
  onSnapshot: (snapshot: SeatStateSnapshot) => void;
  onMessage: (message: LiveSeatsMessage) => void;
}) {
  const t = useTranslations("public.cart");
  const { run, pending, error, clearError } = useApiAction({ refresh: false });
  const [cart, setCart] = useState<Cart | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [availability, setAvailability] = useState<Availability | null>(null);
  // Said when the hall fills up while the buyer is choosing; not every change others make (too much to hear).
  const heard = useRef<Availability | null>(null);
  const hear = useCallback(
    (next: Availability) => {
      if (next !== heard.current && (next === "all_held" || next === "sold_out")) announce(next === "all_held" ? allHeldText : soldOutText);
      heard.current = next;
      setAvailability(next);
    },
    [announce, allHeldText, soldOutText],
  );

  const basket = useBasketRead(setCart);

  const apply = useCallback(
    (message: LiveSeatsMessage) => {
      onMessage(message);
      hear(message.availability);
    },
    [onMessage, hear],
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
      onSnapshot(r.data);
      hear(r.data.availability);
    }
    replay.forEach(apply);
  }, [eventSlug, performanceSlug, onSnapshot, hear, apply, snapshots]);

  // Live: what other buyers (and staff) do arrives as it happens. EventSource connects again by
  // itself, and "ready" comes on every connect, so nothing in between is missed.
  useRoomStream(`performance:${eventSlug}/${performanceSlug}`, {
    onConnect: () => void reload(),
    onMessage: (data) => {
      const message = parseLiveSeatsMessage(data);
      if (message && snapshots.hear(message)) apply(message);
    },
  });

  // Time is up: what was held is free again, and others may have taken it since: ask the server.
  const over = useCallback(() => {
    setCart(null);
    setNotice(t("expired"));
    announce(t("expired"));
    void reload();
  }, [t, reload, announce]);
  // An empty basket has no timer to run out: the next choice starts a new one.
  const empty = !cart || ticketCount(cart) === 0;
  useBasketEnd(endOf(cart), over);

  /** Asks the server to change the basket; its answer, or null when the call itself failed. */
  async function ask(call: () => Promise<ApiResult<Cart>>): Promise<ApiResult<Cart> | null> {
    const answer: { result: ApiResult<Cart> | null } = { result: null };
    await run(async () => (answer.result = await call()));
    return answer.result;
  }

  async function removeFlex(id: string) {
    if (pending) return;
    const result = await ask(() => apiRequest("DELETE", "/cart/flex-passes/{id}", { params: { id } }));
    if (result?.ok) setCart(result.data);
  }

  return { basket, cart, setCart, empty, notice, setNotice, availability, reload, ask, removeFlex, pending, error, clearError };
}
