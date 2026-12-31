import { and, eq, inArray } from "drizzle-orm";
import { type Address } from "@/core/address";
import { type Availability, availabilityOf, canOrder, performanceSale, type PerformanceSale, salesStart } from "@/core/availability";
import { type LocalizedText } from "@/core/text";
import { db, type Reader } from "@/db";
import { event, eventSlug, file, performance, venue } from "@/db/schema";
import { toFileView } from "@/modules/files/view";
import { getRegional } from "@/modules/organization/basics";
import { type Description, detail, type EventDetail, type EventRow } from "./events";
import { placesOf, salesEnds } from "./places";
import { extrasForSale, type ExtraForSale } from "./extras";
import { atCurrentPrice, ticketTypesByEvent } from "./ticket-types";
import {
  type AtPriceNow,
  BUYER_STATUSES,
  buyersCanOpen,
  type EarlyInfo,
  type EntryTimes,
  entryTimesOf,
  type PassDate,
  passDatesOf,
  passOnSale,
  soldOn,
  soldUntil,
  type ZonePrices,
} from "@/core/events";

// What buyers see of events (design doc 05 §2, §3): published events only, with their
// performances (past ones marked `ended`) and how many places are left. Staff see everything through ./events.ts.
// An event is listed when it is `public`; `unlisted` ones open by link; `private` ones not at all.

export type PublicPerformance = {
  id: string;
  slug: string;
  startsAt: Date;
  doorsOpenAt: Date | null;
  endsAt: Date | null;
  label: LocalizedText;
  venue: { name: string; address: Address | null } | null;
  /** One of the time slots of its day. */
  timeSlot: boolean;
  /** Numbered seats (a seating plan) as opposed to free places only. */
  numbered: boolean;
  sale: PerformanceSale;
  /** Only while `sale` is `not_started`: when it starts. */
  salesStartAt: Date | null;
  /** Only while `sale` is `open`: what to tell the buyer. */
  availability: Availability | null;
};

export type PublicEvent = {
  slug: string;
  title: LocalizedText;
  subtitle: LocalizedText;
  description: Description;
  descriptionImages: EventDetail["descriptionImages"];
  image: EventDetail["image"];
  status: "published" | "closed";
  /** All performances, by date: past ones are marked `ended`, cancelled ones `cancelled` (see `sale`). */
  performances: PublicPerformance[];
  /** The cheapest price of a public ticket type, in cents; null when all are free (or there are none). */
  fromPriceCents: number | null;
  hasFreeTickets: boolean;
  /** The flex passes buyers can choose dates for now. Not filled in for one performance's page. */
  flexPasses: PublicFlexPass[];
  /** The passes buyers can choose now. Not filled in for one performance's page. */
  passes: PublicPass[];
  /** Whether anything can still be ordered, over all its performances. */
  sale: "open" | "sold_out" | "closed";
  /** Only while `sale` is `closed`: when the first of its performances goes on sale, if one still does. */
  salesStartAt: Date | null;
  waitingList: boolean;
};

/** One ticket for several dates, on the event's page. */
type PublicPass = {
  id: string;
  name: LocalizedText;
  description: LocalizedText;
  priceCents: number | null;
  early: EarlyInfo | null;
  persons: number;
  /** Set: a card for so many visits, on dates that need not be chosen. */
  visits: number | null;
  dates: PassDate[];
  /** A date on whose page it can be ordered; null when it cannot, e.g. one of its dates is sold out. */
  performanceSlug: string | null;
};

export type PublicFlexPass = Pick<PublicPass, "id" | "name" | "description" | "priceCents" | "early"> & {
  /** How many dates the buyer chooses, and which there are; `free` false: nothing left there. */
  flexDates: number;
  dates: { performanceSlug: string; startsAt: Date; free: boolean }[];
};

export type PublicEventSummary = Pick<PublicEvent, "slug" | "title" | "subtitle" | "image" | "fromPriceCents" | "hasFreeTickets"> & {
  firstStartsAt: Date;
  lastStartsAt: Date;
  /** Number of upcoming performances (all of them when the event is over). */
  performanceCount: number;
  sale: "open" | "sold_out" | "closed" | "ended";
  /** As in `PublicEvent`. */
  salesStartAt: Date | null;
};

type CurrentType = AtPriceNow<EventDetail["ticketTypes"][number]>;

function cheapestPublic(types: CurrentType[]): { fromPriceCents: number | null; hasFreeTickets: boolean } {
  const open = types.filter((t) => t.visibility === "public");
  const prices = open.flatMap((t) =>
    t.priceCents === null ? [] : [t.priceCents, ...Object.values(t.zonePrices).filter((p) => p !== null)],
  );
  return { fromPriceCents: prices.length ? Math.min(...prices) : null, hasFreeTickets: open.some((t) => t.pricing === "free") };
}

function publicPasses(full: EventDetail, types: CurrentType[], performances: PublicPerformance[], now: Date): PublicPass[] {
  return types.flatMap((t) => {
    const dates = passDatesOf(t, full.performances);
    if (!dates || t.visibility !== "public") return [];
    const covered = full.performances.filter((p) => soldOn(t, p.id));
    if (!passOnSale(t, covered, now)) return [];
    const open = performances.filter((p) => soldOn(t, p.id) && p.sale === "open");
    // A card takes no place, so a full date does not matter: only its page must have something to order.
    const free = open.filter((p) => canOrder(p.availability!));
    const soldOut = t.visits ? free.length === 0 : free.length < open.length;
    return [
      {
        id: t.id,
        name: t.name,
        description: t.description,
        priceCents: t.priceCents,
        early: t.early,
        persons: t.persons,
        visits: t.visits,
        dates,
        performanceSlug: soldOut ? null : (free[0]?.slug ?? null),
      },
    ];
  });
}

function publicFlexPasses(full: EventDetail, types: CurrentType[], performances: PublicPerformance[], timeZone: string, now: Date) {
  return types.flatMap((t): PublicFlexPass[] => {
    if (t.flexDates === null || t.visibility !== "public") return [];
    const dates = performances.filter((p) => soldOn(t, p.id) && p.sale === "open" && !p.numbered && soldUntil(t, p, timeZone) > now);
    if (dates.length < t.flexDates) return [];
    return [
      {
        id: t.id,
        name: t.name,
        description: t.description,
        priceCents: t.priceCents,
        early: t.early,
        flexDates: t.flexDates,
        dates: dates.map((p) => ({ performanceSlug: p.slug, startsAt: p.startsAt, free: canOrder(p.availability!) })),
      },
    ];
  });
}

/** `full`: the event's detail when the caller has it already, so it is not read twice. */
export async function toPublic(row: EventRow, now: Date, q: Reader, full?: EventDetail, onlySlug?: string): Promise<PublicEvent> {
  full ??= await detail(row, q);
  const status = row.status as "published" | "closed";
  // `onlySlug`: one performance's page needs only that one, and counting places reads its whole hall.
  // Past performances stay visible (marked `ended`), so an event whose dates are over is not an empty page.
  const shown = full.performances.filter((p) => onlySlug === undefined || p.slug === onlySlug);
  const ends = await salesEnds(q, shown, now);
  const upcoming = shown.filter((p) => ends.get(p.id)! > now);
  const venueIds = [...new Set(shown.flatMap((p) => (p.venueId ? [p.venueId] : [])))];
  const [types, venues, places, rows] = await Promise.all([
    atCurrentPrice(q, full.ticketTypes, now),
    venueIds.length ? q.select().from(venue).where(inArray(venue.id, venueIds)) : [],
    placesOf(q, upcoming, now),
    q
      .select({ id: performance.id, salesStartAt: performance.salesStartAt, salesEndAt: performance.salesEndAt })
      .from(performance)
      .where(eq(performance.eventId, row.id)),
  ]);
  const venueById = new Map(venues.map((v) => [v.id, v]));
  const windows = new Map(rows.map((r) => [r.id, r]));
  const performances = shown.map((p): PublicPerformance => {
    const w = windows.get(p.id)!;
    const sale = performanceSale(
      { status: p.status, startsAt: p.startsAt, salesUntil: ends.get(p.id), salesStartAt: w.salesStartAt, salesEndAt: w.salesEndAt },
      { status, salesStartAt: row.salesStartAt, salesEndAt: row.salesEndAt },
      now,
    );
    const v = p.venueId ? venueById.get(p.venueId) : undefined;
    return {
      id: p.id,
      slug: p.slug,
      startsAt: p.startsAt,
      doorsOpenAt: p.doorsOpenAt,
      endsAt: p.endsAt,
      label: p.label,
      venue: v ? { name: v.name, address: v.address } : null,
      timeSlot: p.timeSlot,
      numbered: p.seatingPlanId !== null,
      sale,
      salesStartAt: sale === "not_started" ? salesStart(w, row) : null,
      availability: sale === "open" ? availabilityOf(places.get(p.id)!) : null,
    };
  });
  return {
    slug: full.slug,
    title: full.title,
    subtitle: full.subtitle,
    description: full.description,
    descriptionImages: full.descriptionImages,
    image: full.image,
    status,
    performances,
    ...summarySale(performances),
    waitingList: full.waitingList,
    ...cheapestPublic(types),
    passes: onlySlug === undefined ? publicPasses(full, types, performances, now) : [],
    flexPasses: onlySlug === undefined ? publicFlexPasses(full, types, performances, (await getRegional(q)).timezone, now) : [],
  };
}

/** For a list: still orderable, sold out everywhere there is sales, or no sales going on (with when they start). */
function summarySale(
  performances: Pick<PublicPerformance, "sale" | "availability" | "salesStartAt">[],
): Pick<PublicEvent, "sale" | "salesStartAt"> {
  const selling = performances.filter((p) => p.sale === "open");
  if (selling.length === 0) {
    const starts = performances.flatMap((p) => (p.salesStartAt ? [p.salesStartAt.getTime()] : []));
    return { sale: "closed", salesStartAt: starts.length ? new Date(Math.min(...starts)) : null };
  }
  return { sale: selling.some((p) => p.availability !== "sold_out") ? "open" : "sold_out", salesStartAt: null };
}

/**
 * The listed events (visibility `public`): those with a performance to come first, soonest first,
 * then the events that are over (marked `ended`), most recent first.
 * The home page asks this on every visit: a few queries for all events together, not a full
 * `toPublic` per event (zones, venues and descriptions are not shown in the list).
 */
export async function listPublicEvents(now = new Date()): Promise<PublicEventSummary[]> {
  const rows = await db()
    .select()
    .from(event)
    .where(and(inArray(event.status, BUYER_STATUSES), eq(event.visibility, "public")));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const imageIds = rows.flatMap((r) => (r.imageFileId ? [r.imageFileId] : []));
  const [performances, types, images] = await Promise.all([
    db().select().from(performance).where(inArray(performance.eventId, ids)),
    ticketTypesByEvent(ids),
    imageIds.length ? db().select().from(file).where(inArray(file.id, imageIds)) : [],
  ]);
  const ends = await salesEnds(db(), performances, now);
  const places = await placesOf(
    db(),
    performances.filter((p) => ends.get(p.id)! > now),
    now,
  );
  const imageById = new Map(images.map((f) => [f.id, toFileView(f)]));
  const current = new Map((await atCurrentPrice(db(), [...types.values()].flat(), now)).map((t) => [t.id, t]));
  return rows
    .flatMap((row): PublicEventSummary[] => {
      const all = performances.filter((p) => p.eventId === row.id);
      if (all.length === 0) return [];
      const comingUp = all.filter((p) => ends.get(p.id)! > now);
      const over = comingUp.length === 0;
      const upcoming = over ? all : comingUp;
      const status = row.status as "published" | "closed";
      const sales = upcoming.map((p) => {
        const sale = performanceSale(
          { ...p, salesUntil: ends.get(p.id) },
          { status, salesStartAt: row.salesStartAt, salesEndAt: row.salesEndAt },
          now,
        );
        return {
          sale,
          salesStartAt: sale === "not_started" ? salesStart(p, row) : null,
          availability: sale === "open" ? availabilityOf(places.get(p.id)!) : null,
        };
      });
      const starts = upcoming.map((p) => p.startsAt.getTime());
      return [
        {
          slug: row.slug,
          title: row.title,
          subtitle: row.subtitle,
          image: row.imageFileId ? (imageById.get(row.imageFileId) ?? null) : null,
          ...cheapestPublic((types.get(row.id) ?? []).map((t) => current.get(t.id)!)),
          firstStartsAt: new Date(Math.min(...starts)),
          lastStartsAt: new Date(Math.max(...starts)),
          performanceCount: upcoming.length,
          ...(over ? { sale: "ended", salesStartAt: null } : summarySale(sales)),
        },
      ];
    })
    .sort((a, b) => {
      const [aOver, bOver] = [a.sale === "ended", b.sale === "ended"];
      if (aOver !== bOver) return aOver ? 1 : -1;
      return aOver ? b.lastStartsAt.getTime() - a.lastStartsAt.getTime() : a.firstStartsAt.getTime() - b.firstStartsAt.getTime();
    });
}

/**
 * The row of an event a buyer may open, by slug. An earlier slug gives `{ redirect }`; a draft,
 * archived or private event is not found. `unlisted` opens (it is only left out of the list).
 */
export async function visibleEventRow(slug: string): Promise<EventRow | { redirect: string } | null> {
  const [row] = await db().select().from(event).where(eq(event.slug, slug));
  if (row) return buyersCanOpen(row) ? row : null;
  const [old] = await db()
    .select({ row: event })
    .from(eventSlug)
    .innerJoin(event, eq(event.id, eventSlug.eventId))
    .where(eq(eventSlug.slug, slug));
  return old && buyersCanOpen(old.row) ? { redirect: old.row.slug } : null;
}

/** An event by slug for a buyer, see `visibleEventRow`. */
export async function findPublicEvent(slug: string, now = new Date()): Promise<PublicEvent | { redirect: string } | null> {
  const found = await visibleEventRow(slug);
  return found && !("redirect" in found) ? toPublic(found, now, db()) : found;
}

/** The id of a performance a buyer may open, by the event's and its own slug; null when there is none (an earlier slug counts as none). */
export async function findPublicPerformanceId(eventSlugValue: string, performanceSlug: string): Promise<string | null> {
  const row = await visibleEventRow(eventSlugValue);
  if (!row || "redirect" in row) return null;
  const [found] = await db()
    .select({ id: performance.id })
    .from(performance)
    .where(and(eq(performance.eventId, row.id), eq(performance.slug, performanceSlug)));
  return found?.id ?? null;
}

// What the checkout page needs of an event (design doc 05 §3, step 5): the ticket types a buyer can
// choose, with their prices per zone, so every seat can offer the types that sell there.

export type CheckoutTicketType = {
  id: string;
  name: LocalizedText;
  description: LocalizedText;
  priceCents: number | null;
  zonePrices: ZonePrices;
  early: EarlyInfo | null;
  /** A family ticket: for this many people, on as many seats. */
  persons: number;
  minPerOrder: number | null;
  maxPerOrder: number | null;
  /** A flex pass: a name is for the pass, not per date. */
  flexDates: number | null;
  /** Every ticket needs a name. */
  requiresAttendeeName: boolean;
  /** The dates it is sold on now; null = all. */
  dates: (EntryTimes & { performanceSlug: string })[] | null;
};

export type CheckoutPage = { event: { slug: string; title: LocalizedText }; ticketTypes: CheckoutTicketType[]; extras: ExtraForSale[] };

/** The event by its slug (an earlier slug gives `{ redirect }`); null when it is unknown or not for sale. */
export async function findCheckoutPage(slug: string, now = new Date()): Promise<CheckoutPage | { redirect: string } | null> {
  const row = await visibleEventRow(slug);
  if (!row) return null;
  if ("redirect" in row) return { redirect: row.redirect };
  const [full, { timezone }] = await Promise.all([detail(row), getRegional()]);
  const openDates = (t: EventDetail["ticketTypes"][number]) =>
    full.performances.filter((p) => soldOn(t, p.id) && (t.passScan !== null || soldUntil(t, p, timezone) > now));
  const types = await atCurrentPrice(db(), full.ticketTypes, now);
  return {
    event: { slug: row.slug, title: row.title },
    extras: await extrasForSale(full.id),
    ticketTypes: types
      .filter((t) => t.visibility === "public")
      .map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        priceCents: t.priceCents,
        zonePrices: t.zonePrices,
        early: t.early,
        persons: t.persons,
        minPerOrder: t.minPerOrder,
        maxPerOrder: t.maxPerOrder,
        flexDates: t.flexDates,
        requiresAttendeeName: t.requiresAttendeeName,
        dates:
          !t.dates && openDates(t).length === full.performances.length
            ? null
            : openDates(t).map((p) => ({ performanceSlug: p.slug, ...entryTimesOf(t, p.id) })),
      })),
  };
}
