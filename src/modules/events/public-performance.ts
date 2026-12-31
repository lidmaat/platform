import { and, eq, inArray, ne } from "drizzle-orm";
import {
  type EarlyInfo,
  type EntryTimes,
  entryTimesOf,
  NOT_FREE_SEAT_STATUSES,
  type PassDate,
  passDatesOf,
  passOnSale,
  priceInZone,
  type SeatStatus,
  soldOn,
  soldUntil,
} from "@/core/events";
import { type SeatStateSnapshot } from "@/core/live-seats";
import { createSingleFlight } from "@/core/single-flight";
import { ticketLimit } from "@/core/orders";
import { type LocalizedText } from "@/core/text";
import { db } from "@/db";
import { processState } from "@/server/process-state";
import { performance, performanceSeat, seat } from "@/db/schema";
import { type Layout, seatsPerZone } from "@/seating/layout";
import { getRegional } from "@/modules/organization/basics";
import { detail } from "./events";
import { frozenLayout } from "./frozen-layout";
import { liveStatus, standingOfPerformance } from "./places";
import { atCurrentPrice } from "./ticket-types";
import { findPublicPerformanceId, type PublicEvent, type PublicPerformance, toPublic, visibleEventRow } from "./public";

// One performance as a buyer sees it (design doc 05 §3, step 3): its frozen seating plan with the
// state of every seat, and what each ticket type costs in each zone.

/** What a ticket type costs in a zone, in cents: null = free, "unavailable" = not for sale there. */
export type ZonePrice = number | null | "unavailable";

type PublicTicketType = {
  id: string;
  name: LocalizedText;
  description: LocalizedText;
  priceCents: number | null;
  /** What the price is until when, while an early one counts. */
  early: EarlyInfo | null;
  /** A family ticket: for this many people. */
  persons: number;
  /** The most of this type in one order, when it has its own limit. */
  maxPerOrder: number | null;
  /** A card for so many visits: it takes no place on this date. */
  visits: number | null;
  /** A pass: every date it gives entry to. Null for a ticket for this date only. */
  passDates: PassDate[] | null;
} & EntryTimes;

type PublicZone = {
  key: string;
  name: LocalizedText;
  color: string;
  seatCount: number;
  /** Per ticket type of the page, in the same order. */
  prices: ZonePrice[];
};

export type PublicPerformancePage = {
  event: Pick<PublicEvent, "slug" | "title" | "subtitle" | "image">;
  performance: PublicPerformance;
  /** The ticket types buyers can choose on this date (not the box-office-only ones). */
  ticketTypes: PublicTicketType[];
  /** Numbered seats: the plan as it was frozen, and the state of every seat that is not free (blocked ones included, without why). */
  plan: { layout: Layout; states: Record<string, SeatStatus>; preventSingleSeats: boolean } | null;
  zones: PublicZone[];
  /** Places without a seat still to be had (free seating): null when unlimited, or with a seating plan (`performance.numbered`). */
  freePlaces: number | null;
  /** A sold-out date has a waiting list. */
  waitingList: boolean;
  /** The most tickets one order may hold. */
  ticketLimit: number;
  /** Free seating: what a ticket type costs, in the same order as `ticketTypes`. */
  freePrices: (number | null)[];
};

/**
 * A performance still to come, by the event's and its own slug. An earlier event slug gives
 * `{ redirect }` (to the same page of the current slug); an unknown or hidden one gives null.
 */
export async function findPublicPerformance(
  eventSlugOrOld: string,
  performanceSlug: string,
  now = new Date(),
): Promise<PublicPerformancePage | { redirect: string } | null> {
  const row = await visibleEventRow(eventSlugOrOld);
  if (!row) return null;
  if ("redirect" in row) return { redirect: row.redirect };

  const full = await detail(row);
  const view = await toPublic(row, now, db(), full, performanceSlug);
  const found = view.performances.find((p) => p.slug === performanceSlug);
  // Past dates are shown on the event page, but there is nothing to order on them.
  if (!found || (found.startsAt <= now && found.sale !== "open")) return null;
  const { timezone } = await getRegional();

  const current = await atCurrentPrice(db(), full.ticketTypes, now);
  const ticketTypes = current.filter(
    (t) =>
      t.visibility === "public" &&
      soldOn(t, found.id) &&
      // Its dates are chosen on the event's page.
      t.flexDates === null &&
      (t.passScan !== null || soldUntil(t, found, timezone) > now) &&
      passOnSale(
        t,
        full.performances.filter((p) => soldOn(t, p.id)),
        now,
      ),
  );
  const [stored] = await db().select({ versionId: performance.seatingPlanVersionId }).from(performance).where(eq(performance.id, found.id));

  let plan: PublicPerformancePage["plan"] = null;
  let zones: PublicZone[] = [];
  if (stored?.versionId) {
    const [layout, seats] = await Promise.all([
      frozenLayout(db(), stored.versionId),
      // Only the seats that are not free (a missing seat is free): when a sale opens that is next to
      // nothing, and the page carries it for every buyer.
      db()
        .select({ key: seat.seatKey, status: liveStatus(now) })
        .from(performanceSeat)
        .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
        .where(
          and(
            eq(performanceSeat.performanceId, found.id),
            inArray(performanceSeat.status, NOT_FREE_SEAT_STATUSES),
            ne(liveStatus(now), "available"),
          ),
        ),
    ]);
    if (layout) {
      const counts = seatsPerZone(layout);
      plan = {
        layout,
        states: Object.fromEntries(seats.map((s) => [s.key, s.status])),
        preventSingleSeats: row.settings.preventSingleSeats !== false,
      };
      zones = layout.zones
        .filter((z) => (counts.get(z.key) ?? 0) > 0)
        .map((z) => ({
          key: z.key,
          name: z.name,
          color: z.color,
          seatCount: counts.get(z.key)!,
          prices: ticketTypes.map((t) => priceInZone(t, z.key)),
        }));
    }
  }

  return {
    event: { slug: view.slug, title: view.title, subtitle: view.subtitle, image: view.image },
    performance: found,
    ticketTypes: ticketTypes.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      priceCents: t.priceCents,
      early: t.early,
      persons: t.persons,
      visits: t.visits,
      maxPerOrder: t.maxPerOrder,
      passDates: passDatesOf(t, full.performances),
      ...entryTimesOf(t, found.id),
    })),
    ticketLimit: ticketLimit(row.maxTicketsPerOrder),
    waitingList: row.settings.waitingList === true,
    plan,
    zones,
    freePlaces: found.numbered ? null : (await standingOfPerformance(db(), found.id, now)).freePlaces,
    freePrices: ticketTypes.map((t) => t.priceCents),
  };
}

// Every browser on the page asks for this when its stream (re)connects: at the start of a sale, or all
// at once after the connection to Postgres came back. Asked together, it is read once.
const snapshots = processState("events.seat-state", () => createSingleFlight<SeatStateSnapshot | null>());

/**
 * The seats of a performance that are not free, and how it stands: what the map needs on
 * (re)connecting to the live updates. Null when there is no such performance for buyers.
 */
export function seatStateSnapshot(eventSlug: string, performanceSlug: string, now = new Date()): Promise<SeatStateSnapshot | null> {
  return snapshots.run(`${eventSlug}/${performanceSlug}`, () => readSeatState(eventSlug, performanceSlug, now));
}

async function readSeatState(eventSlug: string, performanceSlug: string, now: Date): Promise<SeatStateSnapshot | null> {
  const id = await findPublicPerformanceId(eventSlug, performanceSlug);
  if (!id) return null;
  const live = liveStatus(now);
  const [rows, { availability, freePlaces }] = await Promise.all([
    db()
      .select({ key: seat.seatKey, status: live })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      // The stored status too: a seat that is free in it is free live as well, and (performance, status)
      // is an index. A list, because Postgres can use `in` for an index and `<>` not.
      .where(and(eq(performanceSeat.performanceId, id), inArray(performanceSeat.status, NOT_FREE_SEAT_STATUSES), ne(live, "available"))),
    standingOfPerformance(db(), id, now),
  ]);
  return {
    unavailable: Object.fromEntries(rows.map((r) => [r.key, r.status as Exclude<SeatStatus, "available">])),
    availability,
    freePlaces,
  };
}
