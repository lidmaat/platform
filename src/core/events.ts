import type { createFormatter } from "use-intl/core";
import { nextDay, zonedParts, zonedTime } from "./time";
import { MAX_PRICE_CENTS, splitCents } from "./money";

// Events and performances (design doc 03 §event, §performance, design doc 05 §2).

export const EVENT_STATUSES = ["draft", "published", "closed", "archived"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

/** public = listed; unlisted = only with the link; private = not visible to buyers. */
export const EVENT_VISIBILITIES = ["public", "unlisted", "private"] as const;
export type EventVisibility = (typeof EVENT_VISIBILITIES)[number];

export const BUYER_STATUSES = ["published", "closed"] as const satisfies readonly EventStatus[];
/** Whether the event's public page opens for buyers. */
export const buyersCanOpen = (e: { status: EventStatus; visibility: EventVisibility }): boolean =>
  (BUYER_STATUSES as readonly EventStatus[]).includes(e.status) && e.visibility !== "private";

/** Only `cancelled` is stored; on sale / sold out / closed are derived (design doc 08, 2026-11-14). */
export const PERFORMANCE_STATUSES = ["scheduled", "cancelled"] as const;

export type PerformanceStatus = (typeof PERFORMANCE_STATUSES)[number];

/**
 * How long after its start a performance still counts as running: the scanner, the box office and the
 * dashboard still offer it (late arrivals, a long show). One value, so they never disagree.
 */
export const LIVE_WINDOW_MS = 6 * 3600_000;

/** Whether a date no longer counts as running: past that window, or its end when that is later. */
export const isOver = (p: { startsAt: Date; endsAt: Date | null }, now: Date): boolean => overAt(p) < now.getTime();

const overAt = (p: { startsAt: Date; endsAt: Date | null }): number =>
  Math.max(p.startsAt.getTime() + LIVE_WINDOW_MS, p.endsAt?.getTime() ?? 0);

/**
 * The performance the scanner and the box office open on: the one that starts, or started, closest to now. Not simply the
 * running one: a matinee stays in the list for hours, while people are already coming in for the evening.
 */
export function nearestPerformance<T extends { startsAt: Date }>(performances: readonly T[], now: Date): T | null {
  const distance = (p: T) => Math.abs(p.startsAt.getTime() - now.getTime());
  return performances.reduce<T | null>((best, p) => (best && distance(best) <= distance(p) ? best : p), null);
}

/** A seat at one performance: free, in someone's basket (M2), sold (M2), or not for sale. */
export const SEAT_STATUSES = ["available", "held", "sold", "blocked"] as const;
export type SeatStatus = (typeof SEAT_STATUSES)[number];

/** Every status except `available`: the seats that are not free. */
export const NOT_FREE_SEAT_STATUSES = SEAT_STATUSES.filter((s) => s !== "available");

export type EventSettings = {
  /** "No single seats" (design doc 05 §4); on unless the event turns it off. */
  preventSingleSeats?: boolean;
  /** Buyers can put themselves on a list for a sold-out date; off unless the event turns it on. */
  waitingList?: boolean;
  /** How long an offer from that list lasts. */
  offerHours?: number;
};

export const DEFAULT_OFFER_HOURS = 24;
export const MAX_OFFER_HOURS = 168;

/** URL part of a performance: its start on the organization's clocks, `2027-03-14-2000`. */
export function performanceSlug(startsAt: Date, timeZone: string): string {
  const { day, time } = zonedParts(startsAt, timeZone);
  return `${day}-${time.replace(":", "")}`;
}

export type PerformanceTimes = { startsAt: Date; endsAt: Date | null; doorsOpenAt: Date | null };

/** What is wrong with the times of a performance, or null. */
export function performanceTimesError(t: PerformanceTimes): "ends_before_start" | "doors_after_start" | null {
  if (t.endsAt && t.endsAt <= t.startsAt) return "ends_before_start";
  if (t.doorsOpenAt && t.doorsOpenAt > t.startsAt) return "doors_after_start";
  return null;
}

// Ticket types ("tarieven") of an event (design doc 03 §ticket_type): adult, child, free ticket...

export const TICKET_PRICINGS = ["fixed", "free"] as const;
export type TicketPricing = (typeof TICKET_PRICINGS)[number];

/** public = buyers choose it; box_office_only = only staff can sell it (free tickets, ...). */
export const TICKET_VISIBILITIES = ["public", "box_office_only"] as const;
export type TicketVisibility = (typeof TICKET_VISIBILITIES)[number];

/**
 * Exceptions per seating zone, by zone key: another price (cents, incl. VAT),
 * or null = not for sale in that zone. A zone not listed has the ticket type's own price.
 * Free ticket types can only be "not for sale" somewhere. The same for all performances.
 */
export type ZonePrices = Record<string, number | null>;

/** Entry times on the clocks of the date's own day ("18:00"); null = no limit on that side. */
export type EntryTimes = { entryFrom: string | null; entryUntil: string | null };

/** A date a ticket type is sold on, and when it gives entry there. */
export type TicketTypeDate = { performanceId: string } & EntryTimes;

// A pass: a ticket type that is one ticket for all its dates (a day ticket, a weekend). It takes a place on each of them.

/**
 * How often a pass goes in: once for all its dates (then a wristband), once a day, or once per date. `visits`: a card for a
 * number of visits, once per date; nobody knows which dates, so it takes no place on them.
 */
export const PASS_SCANS = ["once", "per_day", "per_date", "visits"] as const;
export type PassScan = (typeof PASS_SCANS)[number];

export const MAX_VISITS = 100;

/** A flex pass: the buyer chooses this many of the dates it is sold on, and gets a place and a ticket on each. */
export const MAX_FLEX_DATES = 20;

/** How many places (order line quantities) one ticket of this type is made of: the people of a family, the dates of a flex pass. */
export const placesPerTicket = (t: { persons: number; flexDates: number | null }): number => t.persons * (t.flexDates ?? 1);

/** Until when a pass is sold online: until its first or its last date starts. */
export const PASS_SALES = ["first_date", "last_date"] as const;
export type PassSale = (typeof PASS_SALES)[number];

/**
 * Whether a ticket has nothing left to go in with (coming back in with re-entry aside). `timesIn`: how often it went in;
 * `dates`: those of a pass, which goes in once on each date or day.
 */
export function ticketUsedUp(
  t: {
    passScan: PassScan | null;
    visits: number | null;
    firstCheckedInAt: Date | null;
    timesIn: number;
    dates: readonly { startsAt: Date }[] | null;
  },
  timeZone: string,
): boolean {
  if (t.visits !== null) return t.timesIn >= t.visits;
  if (t.firstCheckedInAt === null) return false;
  if (!t.dates || t.passScan === null || t.passScan === "once") return true;
  const times = t.passScan === "per_day" ? new Set(t.dates.map((d) => zonedParts(d.startsAt, timeZone).day)).size : t.dates.length;
  return t.timesIn >= times;
}

/** A date of a pass, for who holds it. */
export type PassDate = { startsAt: Date } & EntryTimes;

/** Whether a pass with these dates is still sold online; cancelled dates do not count. Always true for other ticket types. */
export function passOnSale(
  t: { passScan: PassScan | null; passSaleUntil: PassSale },
  dates: readonly { startsAt: Date; status: PerformanceStatus }[],
  now: Date,
): boolean {
  if (t.passScan === null) return true;
  const starts = dates.filter((d) => d.status === "scheduled").map((d) => d.startsAt.getTime());
  if (starts.length === 0) return false;
  return (t.passSaleUntil === "first_date" ? Math.min(...starts) : Math.max(...starts)) > now.getTime();
}

/** The dates a pass gives entry to (of `performances`, in their order), null for other ticket types. */
export function passDatesOf(
  t: { passScan: PassScan | null; dates: readonly TicketTypeDate[] | null },
  performances: readonly { id: string; startsAt: Date; status: PerformanceStatus }[],
): PassDate[] | null {
  if (t.passScan === null) return null;
  return performances
    .filter((p) => p.status === "scheduled" && soldOn(t, p.id))
    .map((p) => ({ startsAt: p.startsAt, ...entryTimesOf(t, p.id) }));
}

/** Whether a ticket type is sold on this date. `dates` null = on all of them, also those added later. */
export const soldOn = (t: { dates: readonly TicketTypeDate[] | null }, performanceId: string): boolean =>
  t.dates === null || t.dates.some((d) => d.performanceId === performanceId);

/** The entry times of a ticket type on this date. */
export function entryTimesOf(t: { dates: readonly TicketTypeDate[] | null }, performanceId: string): EntryTimes {
  const date = t.dates?.find((d) => d.performanceId === performanceId);
  return { entryFrom: date?.entryFrom ?? null, entryUntil: date?.entryUntil ?? null };
}

/**
 * The instants between which a ticket gives entry. An end that is not after the start of the entry (or, without
 * one, of the date) means after midnight.
 */
export function entryWindow(startsAt: Date, entry: EntryTimes, timeZone: string): { from: Date | null; until: Date | null } {
  const { day } = zonedParts(startsAt, timeZone);
  const from = entry.entryFrom ? zonedTime(day, entry.entryFrom, timeZone) : null;
  let until = entry.entryUntil ? zonedTime(day, entry.entryUntil, timeZone) : null;
  if (until && until <= (from ?? startsAt)) until = zonedTime(nextDay(day), entry.entryUntil!, timeZone);
  return { from, until };
}

/**
 * Until when a ticket type (no pass, see `passOnSale`) is sold online for a date: until its entry ends, or without an
 * end until the date starts. Never after the date is over: the scanner does not show it anymore.
 */
export function soldUntil(t: { dates: readonly TicketTypeDate[] | null }, p: { id: string } & SaleTimes, timeZone: string): Date {
  const { until } = entryWindow(p.startsAt, entryTimesOf(t, p.id), timeZone);
  return until ? new Date(Math.min(until.getTime(), overAt(p))) : saleEndOf(p);
}

export type SaleTimes = { startsAt: Date; endsAt: Date | null; timeSlot: boolean };

/** Until when a date is sold online when no ticket type says otherwise: until it starts, a time slot until it ends. */
export const saleEndOf = (p: SaleTimes): Date => (p.timeSlot && p.endsAt ? p.endsAt : p.startsAt);

// Time slots: dates of an event that people come in on (a museum, a walk), made many at a time.

export const MAX_TIME_SLOTS = 100;

/** The dates as people look at them: the time slots of a day together, every other date by itself. Keeps the order. */
export const slotDays = <T extends { startsAt: Date; timeSlot: boolean }>(performances: readonly T[], timeZone: string): T[][] => [
  ...Map.groupBy(performances, (p) => (p.timeSlot ? zonedParts(p.startsAt, timeZone).day : p)).values(),
];

export type TimeSlotInput = {
  /** From this day (YYYY-MM-DD) to this one, the same slots every day. */
  day: string;
  lastDay: string;
  /** "HH:MM" on the organization's clocks: the first slot starts, the last one ends. */
  from: string;
  until: string;
  minutes: number;
};

/** The slots, in order, or null when there are none or too many. A slot that the clock change skips is left out. */
export function timeSlots(
  { day, lastDay, from, until, minutes }: TimeSlotInput,
  timeZone: string,
): { startsAt: Date; endsAt: Date }[] | null {
  const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const timeOf = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  // Midnight as an end is the end of the day.
  const end = minuteOf(until) || 24 * 60;
  const at = (d: string, minute: number) =>
    minute === 24 * 60 ? zonedTime(nextDay(d), "00:00", timeZone) : zonedTime(d, timeOf(minute), timeZone);
  const slots: { startsAt: Date; endsAt: Date }[] = [];
  if (minutes < 1) return null;
  for (let d = day; d <= lastDay; d = nextDay(d)) {
    for (let minute = minuteOf(from); minute + minutes <= end; minute += minutes) {
      const slot = { startsAt: at(d, minute), endsAt: at(d, minute + minutes) };
      if (slot.endsAt > slot.startsAt && !slots.some((s) => s.startsAt.getTime() === slot.startsAt.getTime())) slots.push(slot);
      if (slots.length > MAX_TIME_SLOTS) return null;
    }
  }
  return slots.length > 0 ? slots : null;
}

/** Until when a buyer may change the name on a ticket: until the entry of its (first) date begins. */
export const renameUntil = (dates: readonly PassDate[], timeZone: string): Date =>
  new Date(Math.min(...dates.map((d) => (entryWindow(d.startsAt, d, timeZone).from ?? d.startsAt).getTime())));

/** "Toegang van 18:00 tot 02:00" for buyers and staff, null without entry times. `t`: the texts of `public.entry`. */
export function entryText(
  { entryFrom: from, entryUntil: until }: EntryTimes,
  t: (key: "between" | "from" | "until", values: { from: string; until: string }) => string,
): string | null {
  if (!from && !until) return null;
  return t(from && until ? "between" : from ? "from" : "until", { from: from ?? "", until: until ?? "" });
}

/** A pass with more dates than this is described by its first and last one. */
const LISTED_PASS_DATES = 8;

/**
 * "Geldig op vr 25 dec. en za 26 dec. (toegang van 18:00 tot 02:00)": the dates of a pass. `format`: next-intl's formatter,
 * `t`: the texts of `public.entry`.
 */
export function passText(
  dates: readonly ({ startsAt: Date | string } & EntryTimes)[],
  format: Pick<ReturnType<typeof createFormatter>, "dateTime" | "list">,
  t: Parameters<typeof entryText>[1] &
    ((key: "validOn", values: { dates: string }) => string) &
    ((key: "validBetween", values: { from: string; until: string }) => string),
  timeZone?: string,
): string {
  const at = (d: { startsAt: Date | string }) => new Date(d.startsAt);
  if (dates.length > LISTED_PASS_DATES && dates.every((d) => !entryText(d, t))) {
    const day = (d: { startsAt: Date | string }) => format.dateTime(at(d), { day: "numeric", month: "short", year: "numeric", timeZone });
    return t("validBetween", { from: day(dates[0]!), until: day(dates.at(-1)!) });
  }
  const text = dates.map((d) => {
    const day = format.dateTime(at(d), { weekday: "short", day: "numeric", month: "short", timeZone });
    const entry = entryText(d, t);
    return entry ? `${day} (${entry.charAt(0).toLowerCase()}${entry.slice(1)})` : day;
  });
  // The time slots of a day read the same.
  return t("validOn", { dates: format.list(new Set(text)) });
}

/** At most this many zone exceptions per ticket type (a plan has at most 50 zones). */
export const MAX_ZONE_PRICES = 100;

export type TicketTypeRules = {
  pricing: TicketPricing;
  priceCents: number | null;
  minPerOrder: number | null;
  maxPerOrder: number | null;
  maxPerPerformance: number | null;
  zonePrices?: ZonePrices;
  passScan?: PassScan | null;
  dates?: readonly TicketTypeDate[] | null;
  persons?: number;
  visits?: number | null;
  flexDates?: number | null;
} & Partial<EarlyPrice>;

export type TicketTypeProblem =
  | "early_price_invalid"
  | "persons_invalid"
  | "visits_invalid"
  | "flex_dates_invalid"
  | "pass_dates_invalid"
  | "price_required"
  | "price_not_allowed"
  | "price_too_high"
  | "min_above_max"
  | "zone_price_invalid";

/** What is wrong with a ticket type, or null. */
export function ticketTypeProblem(t: TicketTypeRules): TicketTypeProblem | null {
  if (t.pricing === "fixed" && (t.priceCents === null || t.priceCents < 1)) return "price_required";
  if (t.pricing === "free" && t.priceCents !== null) return "price_not_allowed";
  if (t.priceCents !== null && t.priceCents > MAX_PRICE_CENTS) return "price_too_high";
  if (t.minPerOrder !== null && t.maxPerOrder !== null && t.minPerOrder > t.maxPerOrder) return "min_above_max";
  if (t.passScan && (t.dates?.length ?? 0) < 2) return "pass_dates_invalid";
  const zones = Object.values(t.zonePrices ?? {});
  if (zones.length > MAX_ZONE_PRICES) return "zone_price_invalid";
  for (const price of zones) {
    if (price === null) continue;
    if (t.pricing === "free" || !Number.isInteger(price) || price < 1 || price > MAX_PRICE_CENTS) return "zone_price_invalid";
  }
  const persons = t.persons ?? 1;
  if (!Number.isInteger(persons) || persons < 1 || persons > MAX_PERSONS) return "persons_invalid";
  const between = (n: number, max: number) => Number.isInteger(n) && n >= 2 && n <= max;
  const visits = t.visits ?? null;
  if ((t.passScan === "visits") !== (visits !== null) || (visits !== null && (!between(visits, MAX_VISITS) || persons > 1)))
    return "visits_invalid";
  const flex = t.flexDates ?? null;
  if (flex !== null && (!between(flex, MAX_FLEX_DATES) || t.passScan || persons > 1 || (t.dates && t.dates.length < flex)))
    return "flex_dates_invalid";
  return earlyPriceValid(t) ? null : "early_price_invalid";
}

// Early bird ("vroegboekprijs"): a lower price until a date, for the first tickets, or both (whichever comes first).

export type EarlyPrice = {
  /** Null = no early price. */
  earlyPriceCents: number | null;
  /** The early price in the zones with a price of their own; one that is not listed has none. */
  earlyZonePrices: Record<string, number>;
  earlyUntil: Date | null;
  /** For the first this many tickets sold, over all dates. */
  earlyQuantity: number | null;
};

function earlyPriceValid(t: TicketTypeRules): boolean {
  const zones = Object.entries(t.earlyZonePrices ?? {});
  const early = t.earlyPriceCents ?? null;
  if (early === null) return zones.length === 0 && !t.earlyUntil && (t.earlyQuantity ?? null) === null;
  const lower = (price: number, regular: number | null | undefined) =>
    Number.isInteger(price) && price >= 1 && regular != null && price < regular;
  return (
    (!!t.earlyUntil || (t.earlyQuantity ?? 0) > 0) &&
    lower(early, t.priceCents) &&
    zones.every(([zone, price]) => lower(price, t.zonePrices?.[zone]))
  );
}

/** Whether the early price counts now, `sold` being the tickets that were already sold. */
export const earlyPriceOn = (t: Omit<EarlyPrice, "earlyZonePrices">, sold: number, now: Date): boolean =>
  t.earlyPriceCents !== null && (!t.earlyUntil || now < t.earlyUntil) && (t.earlyQuantity === null || sold < t.earlyQuantity);

/** What a buyer sees next to an early price: until when it counts, whether it is only for the first tickets, and what comes after. */
export type EarlyInfo = { until: Date | null; limited: boolean; regularCents: number };

/**
 * "Vroegboekprijs tot 1 maart, daarna € 15,00". `regular`: the price after it, already formatted; left out where it differs
 * per zone. `format`: next-intl's formatter, `t`: the texts of `public.early`.
 */
export function earlyText(
  early: EarlyInfo,
  regular: string | null,
  format: Pick<ReturnType<typeof createFormatter>, "dateTime">,
  t: (key: "until" | "limited" | "both", values: { date: string; regular: string }) => string,
  timeZone?: string,
): string {
  const date = early.until
    ? format.dateTime(early.until, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone })
    : "";
  return t(early.until ? (early.limited ? "both" : "until") : "limited", { date, regular: regular ?? "none" });
}

/** A ticket type at the price of now: everything that sells works with this one. */
export type AtPriceNow<T> = T & { early: EarlyInfo | null };

export function atPriceNow<T extends EarlyPrice & { priceCents: number | null; zonePrices: ZonePrices }>(
  t: T,
  sold: number,
  now: Date,
): AtPriceNow<T> {
  if (!earlyPriceOn(t, sold, now)) return { ...t, early: null };
  return {
    ...t,
    priceCents: t.earlyPriceCents,
    zonePrices: { ...t.zonePrices, ...t.earlyZonePrices },
    early: { until: t.earlyUntil, limited: t.earlyQuantity !== null, regularCents: t.priceCents! },
  };
}

// A family ticket: one price for `persons` people. It takes that many places and gives that many tickets.

export const MAX_PERSONS = 20;

type FamilySeat = { performanceId: string; ticketTypeId: string; persons: number; price: number };

/**
 * Seats with their ticket types, as what each costs: the seats of a family ticket share its price and get the same `group`
 * number, in the order they come in and only at one price (a zone) and on one date. `incomplete`: a family ticket type whose
 * seats do not make whole families.
 */
export function familySeats(seats: readonly FamilySeat[]): { units: { group: number | null; unit: number }[]; incomplete: string | null } {
  const units = seats.map((s) => ({ group: null as number | null, unit: s.price }));
  const open = new Map<string, number[]>();
  let groups = 0;
  seats.forEach((s, i) => {
    if (s.persons === 1) return;
    const key = `${s.performanceId}/${s.ticketTypeId}/${s.price}`;
    const own = [...(open.get(key) ?? []), i];
    open.set(key, own.length === s.persons ? [] : own);
    if (own.length < s.persons) return;
    const shares = splitCents(s.price, s.persons);
    own.forEach((seat, n) => (units[seat] = { group: groups, unit: shares[n]! }));
    groups++;
  });
  const left = [...open.values()].find((own) => own.length > 0);
  return { units, incomplete: left ? seats[left[0]!]!.ticketTypeId : null };
}

/**
 * Every seat's ticket type after someone picks `typeId` for the seat at `index`, or null when that cannot be. A family ticket
 * takes the seats after it along (or, at the end, those before it); leaving one takes its other seats out of it too.
 */
export function chooseSeatType(
  seats: readonly { performanceId: string; ticketTypeId: string }[],
  index: number,
  typeId: string,
  typeIds: readonly string[],
  personsOf: (typeId: string) => number,
  /** What a seat costs with a ticket type; null when it does not sell there. */
  priceOf: (index: number, typeId: string) => number | null,
): string[] | null {
  const chosen = seats.map((s) => s.ticketTypeId);
  const { units } = familySeats(
    seats.map((s, i) => ({ ...s, persons: personsOf(s.ticketTypeId), price: priceOf(i, s.ticketTypeId) ?? 0 })),
  );
  const loose = (i: number) => (units[i]!.group !== null && units[i]!.group === units[index]!.group) || personsOf(chosen[i]!) === 1;
  const persons = personsOf(typeId);
  const price = priceOf(index, typeId);
  if (price === null) return null;
  const order = seats.map((_, n) => (index + n) % seats.length);
  const together = order.filter(
    (i) => i === index || (loose(i) && seats[i]!.performanceId === seats[index]!.performanceId && priceOf(i, typeId) === price),
  );
  if (together.length < persons) return null;
  const own = new Set(together.slice(0, persons));
  for (const i of order) {
    if (own.has(i)) chosen[i] = typeId;
    else if (units[i]!.group !== null && units[i]!.group === units[index]!.group) {
      const single = [typeId, ...typeIds].find((id) => personsOf(id) === 1 && priceOf(i, id) !== null);
      if (!single) return null;
      chosen[i] = single;
    }
  }
  return chosen;
}

/**
 * What a ticket type costs on a seat in `zone` (null = a seat without zone, or free seating):
 * its price in cents (null for free), or "unavailable" when it is not for sale there.
 */
export function priceInZone(t: Pick<TicketTypeRules, "priceCents" | "zonePrices">, zone: string | null): number | null | "unavailable" {
  if (zone === null || !t.zonePrices || !(zone in t.zonePrices)) return t.priceCents;
  return t.zonePrices[zone] ?? "unavailable";
}

// Publishing an event (design doc 05 §7): a checklist first, then status
// changes along a fixed set of transitions.

export type PublishInput = {
  performances: {
    id: string;
    status: "scheduled" | "cancelled";
    capacity: number | null;
    startsAt: Date;
    /** Numbered seats: the chosen plan, and whether it can be used (no issues, or already frozen). */
    seatingPlanId?: string | null;
    seatingPlanReady?: boolean;
    /** Frozen, and the plan was saved since: it still sells the older copy. */
    seatingPlanOutdated?: boolean;
  }[];
  ticketTypes: {
    visibility: "public" | "box_office_only";
    priceCents?: number | null;
    zonePrices?: ZonePrices;
    dates?: readonly TicketTypeDate[] | null;
  }[];
  /** The seating zones with seats in the performances' plans. */
  zones?: { key: string }[];
  hasDescription: boolean;
  hasImage: boolean;
  hasSeason: boolean;
  /** An online payment method is switched on and complete (Settings, Payments). */
  hasPaymentMethod: boolean;
};

/** Blocking: publishing is refused. */
export const PUBLISH_PROBLEMS = ["no_performances", "seating_plan_not_ready", "no_ticket_types", "no_payment_method"] as const;
type PublishProblem = (typeof PUBLISH_PROBLEMS)[number];
/** Worth a look, but the organization may have its reasons. */
export const PUBLISH_WARNINGS = [
  "no_public_ticket_type",
  "zone_not_for_sale",
  "performance_not_for_sale",
  "performance_in_past",
  "performance_unlimited",
  "seating_plan_outdated",
  "no_description",
  "no_image",
  "no_season",
] as const;
type PublishWarning = (typeof PUBLISH_WARNINGS)[number];

export type PublishCheck = {
  problems: { code: PublishProblem; performanceId?: string }[];
  warnings: { code: PublishWarning; performanceId?: string; zoneKey?: string }[];
};

/** A public ticket type that costs money somewhere: its own price, or in one of its zones. */
const isPaidOnline = (t: PublishInput["ticketTypes"][number]) =>
  t.visibility === "public" && ((t.priceCents ?? 0) > 0 || Object.values(t.zonePrices ?? {}).some((p) => (p ?? 0) > 0));

export function checkPublish(input: PublishInput, now: Date): PublishCheck {
  const problems: PublishCheck["problems"] = [];
  const warnings: PublishCheck["warnings"] = [];
  const scheduled = input.performances.filter((p) => p.status === "scheduled");

  if (scheduled.length === 0) problems.push({ code: "no_performances" });
  for (const p of scheduled)
    if (p.seatingPlanId && p.seatingPlanReady === false) problems.push({ code: "seating_plan_not_ready", performanceId: p.id });
  for (const p of scheduled) if (p.startsAt < now) warnings.push({ code: "performance_in_past", performanceId: p.id });
  // No capacity and no plan sells without a limit: intended, or forgotten.
  for (const p of scheduled)
    if (p.capacity === null && !p.seatingPlanId) warnings.push({ code: "performance_unlimited", performanceId: p.id });
  // E.g. published again after editing the plan: the copy stays until the seats are renewed.
  for (const p of scheduled) if (p.seatingPlanOutdated) warnings.push({ code: "seating_plan_outdated", performanceId: p.id });

  // Buyers cannot pay for a ticket with a price when no payment method is set up. Free events need none.
  if (!input.hasPaymentMethod && input.ticketTypes.some(isPaidOnline)) problems.push({ code: "no_payment_method" });
  if (input.ticketTypes.length === 0) problems.push({ code: "no_ticket_types" });
  else if (!input.ticketTypes.some((t) => t.visibility === "public")) warnings.push({ code: "no_public_ticket_type" });
  else {
    // Seats in a zone where every public ticket type is "not for sale" cannot be bought online.
    const publicTypes = input.ticketTypes.filter((t) => t.visibility === "public");
    for (const p of scheduled)
      if (!publicTypes.some((t) => soldOn({ dates: t.dates ?? null }, p.id)))
        warnings.push({ code: "performance_not_for_sale", performanceId: p.id });
    for (const zone of input.zones ?? []) {
      const unavailable = (t: (typeof publicTypes)[number]) =>
        priceInZone({ priceCents: t.priceCents ?? null, zonePrices: t.zonePrices }, zone.key) === "unavailable";
      if (publicTypes.every(unavailable)) warnings.push({ code: "zone_not_for_sale", zoneKey: zone.key });
    }
  }

  if (!input.hasDescription) warnings.push({ code: "no_description" });
  if (!input.hasImage) warnings.push({ code: "no_image" });
  if (!input.hasSeason) warnings.push({ code: "no_season" });
  return { problems, warnings };
}

/**
 * Allowed status changes. Back to draft only while there are no orders or baskets
 * (checked by `changeEventStatus`).
 */
const TRANSITIONS: Record<EventStatus, readonly EventStatus[]> = {
  draft: ["published"],
  published: ["closed", "draft", "archived"],
  closed: ["published", "draft", "archived"],
  archived: ["closed"],
};

export function canTransition(from: EventStatus, to: EventStatus): boolean {
  return TRANSITIONS[from].includes(to);
}
