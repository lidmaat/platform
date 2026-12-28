"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useMemo, useState } from "react";
import { SeatMap } from "@/components/seating/seat-map";
import { isRenewalBlock } from "@/core/subscriptions";
import { ROUTES } from "@/core/constants";
import { type SeatStatus } from "@/core/events";
import { type Locale } from "@/core/locale";
import { type Layout } from "@/seating/layout";
import { useLiveRoom } from "./use-live";

// The hall of one date (design doc 05 §7): the plan as it is now, live. Click a seat to see who sits there.

export type HallTicket = {
  id: string;
  orderId: string;
  orderNumber: string;
  buyerName: string;
  /** Who the ticket is for; null when that is the buyer (or not known). */
  attendeeName: string | null;
  ticketType: string;
  seatKey: string | null;
  seat: string | null;
  /** When it was scanned, as a time; null when not in yet. */
  checkedIn: string | null;
};

type Holder = { orderId: string; number: string; buyerName: string };

/** Every seat that has something to tell can be clicked. */
const clickable = (state: SeatStatus) => state !== "available";

export function HallMap({
  room,
  seats,
  holders,
  tickets,
  locale,
  fallback,
}: {
  room: string;
  seats: { layout: Layout; planName: string; states: Record<string, SeatStatus>; blockReasons: Record<string, string> };
  holders: Record<string, Holder>;
  tickets: HallTicket[];
  locale: Locale;
  fallback: Locale;
}) {
  const t = useTranslations("hall");
  const [states, setStates] = useState(seats.states);
  // Fresh data from the server replaces what the live messages made of it.
  const [shown, setShown] = useState(seats.states);
  if (shown !== seats.states) {
    setShown(seats.states);
    setStates(seats.states);
  }
  const [picked, setPicked] = useState<string | null>(null);
  useLiveRoom(room, (message) => setStates((current) => ({ ...current, ...message.changes })));

  const bySeat = useMemo(() => new Map(tickets.filter((tk) => tk.seatKey).map((tk) => [tk.seatKey!, tk])), [tickets]);
  const checkedIn = useMemo(() => new Set(tickets.filter((tk) => tk.checkedIn && tk.seatKey).map((tk) => tk.seatKey!)), [tickets]);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <SeatMap
        layout={seats.layout}
        locale={locale}
        fallback={fallback}
        title={seats.planName}
        states={states}
        checkedIn={checkedIn}
        selected={picked ? new Set([picked]) : undefined}
        onSeatClick={(key) => setPicked((now) => (now === key ? null : key))}
        pickable={clickable}
        className="min-h-[24rem]"
      />
      <aside aria-live="polite" className="space-y-2 text-sm">
        {picked ? (
          <SeatDetails
            seatKey={picked}
            state={states[picked] ?? "available"}
            ticket={bySeat.get(picked)}
            holder={holders[picked]}
            reason={seats.blockReasons[picked]}
          />
        ) : (
          <p className="text-muted-foreground">{t("pickHint")}</p>
        )}
      </aside>
    </div>
  );
}

function SeatDetails({
  seatKey,
  state,
  ticket,
  holder,
  reason,
}: {
  seatKey: string;
  state: SeatStatus;
  ticket: HallTicket | undefined;
  holder: Holder | undefined;
  reason: string | undefined;
}) {
  const t = useTranslations("hall");
  if (ticket) {
    return (
      <div className="space-y-1 rounded-lg border p-3">
        <p className="font-medium">{ticket.seat ?? seatKey}</p>
        <p>{ticket.attendeeName ?? ticket.buyerName}</p>
        {ticket.attendeeName && <p className="text-muted-foreground">{t("boughtBy", { name: ticket.buyerName })}</p>}
        <p className="text-muted-foreground">{ticket.ticketType}</p>
        <p>{ticket.checkedIn ? t("inAt", { time: ticket.checkedIn }) : t("notIn")}</p>
        <Link href={ROUTES.adminOrder(ticket.orderId)} className="underline-offset-4 hover:underline">
          {t("order", { number: ticket.orderNumber })}
        </Link>
      </div>
    );
  }
  if (state === "held") {
    return (
      <div className="space-y-1 rounded-lg border p-3">
        {holder ? (
          <>
            <p>{t("waiting", { name: holder.buyerName })}</p>
            <Link href={ROUTES.adminOrder(holder.orderId)} className="underline-offset-4 hover:underline">
              {t("order", { number: holder.number })}
            </Link>
          </>
        ) : (
          <p>{t("inBasket")}</p>
        )}
      </div>
    );
  }
  if (state === "blocked") {
    const why = isRenewalBlock(reason) ? t("keptForRenewal") : reason;
    return <p className="rounded-lg border p-3">{why ? t("blockedBecause", { reason: why }) : t("blocked")}</p>;
  }
  // Sold a moment ago: the details follow when the page has read them again.
  return <p className="rounded-lg border p-3 text-muted-foreground">{t("justSold")}</p>;
}
