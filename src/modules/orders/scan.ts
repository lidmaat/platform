import { randomUUID } from "node:crypto";
import { containsPattern, type LocalizedText } from "@/core/text";
import { and, asc, eq, gte, ilike, inArray, lt, or, sql } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { entryWindow, type PassScan } from "@/core/events";
import { nextDay, startOfDay, zonedParts } from "@/core/time";
import { type CheckInResult, type TicketStatus } from "@/core/orders";
import { type CheckInMessage } from "@/core/live-seats";
import { performanceRoom } from "@/core/security/realtime-rooms";
import { db, type Reader, type Tx } from "@/db";
import {
  checkIn,
  event,
  extra,
  extraItem,
  order,
  orderLine,
  performance,
  seat,
  ticket,
  ticketType,
  ticketTypePerformance,
  user,
  venue,
} from "@/db/schema";
import { getRegional } from "@/modules/organization";
import { passDatesOfTypes } from "@/modules/events/places";
import { publish } from "@/modules/realtime/hub";
import { logger } from "@/server/logger";
import { type ExtraScan, handOutExtra } from "./extras";
import { announceOrder, checkedInAt, fullName, liveAround, seatColumns, type SeatLabel, seatOf, ticketCounts, ticketsFor } from "./shared";
import { codeFromQr } from "./ticket-code";

// Scanning a ticket at the door (design doc 05 §8, design doc 12 M5.1): one transaction per scan. Every result
// except `invalid` is stored in `check_in` (design doc 03 §7) — that table is the record, so there is no
// audit row per scan. Invalid scans have no ticket to reference: they are logged and rate-limited
// (at the API), not stored.

export type ScanResult = CheckInResult;

export type ScanInput = {
  /** The full QR text; its signature decides whether the code is ours. */
  qr?: string;
  /** A code typed by staff (manual search): trusted as-is, online v1. */
  code?: string;
  /** The scanning staff member (v1: every scan is by the signed-in user). */
  userId: string;
  /** The clock of the scanning device. */
  scannedAt: Date;
  /** The performance the scanner has chosen. */
  performanceId: string;
};

/** What the scanner's screen shows about the ticket (never the code or the signature). */
type ScannedTicket = {
  ticketId: string;
  orderNumber: string;
  attendeeName: string;
  ticketTypeName: LocalizedText;
  seat: SeatLabel;
  /** A pass, and how often it goes in; null for a ticket for one performance. */
  passScan: PassScan | null;
  /** A card for a number of visits: how many, and how many are left after this scan. */
  visits: { total: number; left: number } | null;
};

/** "Binnen: X / Y" for the chosen performance: valid tickets, and how many of them are in. */
type ScanCounts = { checkedIn: number; valid: number };

export type ScanOutcome =
  /** The code of an extra: it is handed out, once. */
  | ExtraScan
  | { result: "invalid" }
  | { result: "ok"; ticket: ScannedTicket; counts: ScanCounts; checkedInAt: Date }
  | { result: "duplicate"; ticket: ScannedTicket; counts: ScanCounts; firstCheckedIn: { at: Date; by: string | null } }
  /** In already, and its ticket type may come back in. */
  | { result: "reentry"; ticket: ScannedTicket; counts: ScanCounts; firstCheckedIn: { at: Date; by: string | null } }
  | {
      result: "wrong_performance";
      ticket: ScannedTicket;
      counts: ScanCounts;
      /** The performance the ticket is actually for (of a pass: the first one still to come). */
      performance: { id: string; startsAt: Date; eventTitle: LocalizedText };
    }
  | { result: "cancelled"; ticket: ScannedTicket; counts: ScanCounts; ticketStatus: TicketStatus }
  /** A card whose visits are all used. */
  | { result: "no_visits_left"; ticket: ScannedTicket; counts: ScanCounts }
  /** Too early or too late for this ticket type (null = no limit on that side). */
  | { result: "outside_hours"; ticket: ScannedTicket; counts: ScanCounts; entry: { from: Date | null; until: Date | null } };

/**
 * The result of a scan from what is known before the ticket row is locked, in the order of
 * design doc 12 M5.1: first the code and the ticket, then the status, the performance, the first scan, the entry times.
 * Pure, so the unit tests cover the mapping.
 */
export function decideScan(args: {
  code: string | null;
  /** For a pass: `performanceId` is the chosen one when it is valid there, `firstCheckedInAt` the first time that counts here. */
  ticket: { status: TicketStatus; performanceId: string; firstCheckedInAt: Date | null } | null;
  performanceId: string;
  /** The chosen performance was cancelled: its tickets no longer go in, though they stay valid for refunds. */
  performanceCancelled?: boolean;
  /** The ticket type gives no entry at the time of the scan. */
  outsideHours?: boolean;
  /** The ticket type lets a ticket that went in come back. */
  reentry?: boolean;
  /** A card for a number of visits: all of them are used. */
  usedUp?: boolean;
}): ScanResult {
  if (!args.code || !args.ticket) return "invalid";
  if (args.ticket.status !== "valid") return "cancelled";
  if (args.ticket.performanceId !== args.performanceId) return "wrong_performance";
  if (args.performanceCancelled) return "cancelled";
  const wasIn = args.ticket.firstCheckedInAt !== null;
  if (wasIn && !args.reentry) return "duplicate";
  if (args.outsideHours) return "outside_hours";
  if (!wasIn && args.usedUp) return "no_visits_left";
  return wasIn ? "reentry" : "ok";
}

/** A device clock this far ahead of the server's is wrong: a scan cannot have happened after it reached us. */
export const SCAN_CLOCK_AHEAD_MS = 2 * 60_000;
/** A scan older than this is not one of tonight's: the device clock is wrong (online v1 sends a scan at once). */
export const SCAN_MAX_AGE_MS = 24 * 60 * 60_000;

/**
 * When a scan happened: the device's clock (it scanned first, the request came after), unless that clock is clearly
 * wrong — more than SCAN_CLOCK_AHEAD_MS ahead of the server, or older than SCAN_MAX_AGE_MS. Then the server's time,
 * `trusted: false`. The door keeps working with a phone whose clock is off; the records keep a believable time.
 */
export function scanTime(device: Date, now: Date): { at: Date; trusted: boolean } {
  const off = device.getTime() - now.getTime();
  if (Number.isNaN(off) || off > SCAN_CLOCK_AHEAD_MS || off < -SCAN_MAX_AGE_MS) return { at: now, trusted: false };
  return { at: device, trusted: true };
}

type TicketRow = {
  ticketId: string;
  status: TicketStatus;
  ticketPerformanceId: string;
  ticketTypeId: string;
  passScan: PassScan | null;
  reentry: boolean;
  visits: number | null;
  /** Set when the ticket type has chosen dates and the scanned performance is one of them. */
  onChosenDate: string | null;
  seatId: string | null;
  firstCheckedInAt: Date | null;
  orderId: string;
  orderNumber: string | null;
  attendeeName: string | null;
  buyerFirstName: string | null;
  buyerLastName: string | null;
  ticketTypeName: LocalizedText;
  groupKind: string | null;
  groupLabel: string | null;
  label: string | null;
  performanceStartsAt: Date;
  entryFrom: string | null;
  entryUntil: string | null;
  eventTitle: LocalizedText;
};

async function loadTicket(tx: Tx, code: string, performanceId: string): Promise<TicketRow | null> {
  const [found] = await tx
    .select({
      ticketId: ticket.id,
      status: ticket.status,
      ticketPerformanceId: ticket.performanceId,
      ticketTypeId: ticket.ticketTypeId,
      passScan: ticketType.passScan,
      reentry: ticketType.reentry,
      visits: ticketType.visits,
      onChosenDate: ticketTypePerformance.performanceId,
      seatId: ticket.seatId,
      firstCheckedInAt: ticket.firstCheckedInAt,
      orderId: order.id,
      orderNumber: order.number,
      attendeeName: ticket.attendeeName,
      buyerFirstName: order.buyerFirstName,
      buyerLastName: order.buyerLastName,
      ticketTypeName: ticketType.name,
      ...seatColumns,
      performanceStartsAt: performance.startsAt,
      entryFrom: ticketTypePerformance.entryFrom,
      entryUntil: ticketTypePerformance.entryUntil,
      eventTitle: event.title,
    })
    .from(ticket)
    .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .innerJoin(ticketType, eq(ticketType.id, ticket.ticketTypeId))
    .innerJoin(performance, eq(performance.id, ticket.performanceId))
    .innerJoin(event, eq(event.id, performance.eventId))
    .leftJoin(
      ticketTypePerformance,
      and(eq(ticketTypePerformance.ticketTypeId, ticket.ticketTypeId), eq(ticketTypePerformance.performanceId, performanceId)),
    )
    .leftJoin(seat, eq(seat.id, ticket.seatId))
    .where(eq(ticket.code, code))
    // Decided under the lock: a cancel or refund that commits meanwhile is seen, not overwritten by an `ok`.
    .for("update", { of: ticket });
  return found ?? null;
}

/** The counts of these performances together: the slots of a day are one at the door. */
const sumCounts = (counts: ReadonlyMap<string, ScanCounts>, performanceIds: readonly string[]): ScanCounts =>
  performanceIds.reduce(
    (sum, id) => ({ valid: sum.valid + (counts.get(id)?.valid ?? 0), checkedIn: sum.checkedIn + (counts.get(id)?.checkedIn ?? 0) }),
    { valid: 0, checkedIn: 0 },
  );

/** What the scanner takes together with `chosen`: with a time slot the others of its event and day, soonest first. */
async function scanScope(
  q: Reader,
  chosen: Pick<typeof performance.$inferSelect, "id" | "eventId" | "startsAt" | "timeSlot" | "status">,
  timeZone: string,
) {
  if (!chosen.timeSlot) return [chosen];
  const { day } = zonedParts(chosen.startsAt, timeZone);
  return q
    .select()
    .from(performance)
    .where(
      and(
        eq(performance.eventId, chosen.eventId),
        eq(performance.timeSlot, true),
        gte(performance.startsAt, startOfDay(day, timeZone)),
        lt(performance.startsAt, startOfDay(nextDay(day), timeZone)),
      ),
    )
    .orderBy(asc(performance.startsAt), asc(performance.id));
}

/**
 * When and by whom the ticket first went in, as far as it counts for this performance: null when it may still go in. A
 * pass goes in again every day or date (`passScan`); any other ticket once. The slots of a day (`scope`) are one date.
 */
async function firstCheckIn(
  tx: Tx,
  found: Pick<TicketRow, "ticketId" | "firstCheckedInAt" | "passScan">,
  chosen: { id: string; startsAt: Date },
  scope: readonly { id: string }[],
  timeZone: string,
): Promise<{ at: Date; by: string | null } | null> {
  if (found.firstCheckedInAt === null) return null;
  const rows = await tx
    .select({ at: checkIn.scannedAt, by: user.name, performanceId: performance.id, startsAt: performance.startsAt })
    .from(checkIn)
    .innerJoin(performance, eq(performance.id, checkIn.performanceId))
    .leftJoin(user, eq(user.id, checkIn.userId))
    .where(and(eq(checkIn.ticketId, found.ticketId), eq(checkIn.result, "ok")))
    .orderBy(asc(checkIn.scannedAt), asc(checkIn.id));
  // The day of the date, not of the clock: a scan after midnight still belongs to the evening before.
  const dayOf = (d: Date) => zonedParts(d, timeZone).day;
  const counts = (r: (typeof rows)[number]) =>
    found.passScan === "per_date" || found.passScan === "visits"
      ? scope.some((p) => p.id === r.performanceId)
      : found.passScan === "per_day"
        ? dayOf(r.startsAt) === dayOf(chosen.startsAt)
        : true;
  const row = rows.find(counts);
  if (row) return { at: row.at, by: row.by };
  if (found.passScan !== null && found.passScan !== "once") return null;
  // `first_checked_in_at` is only ever set together with an `ok` row, so that row is here; the
  // fallback is for a ticket checked in before this table existed.
  return { at: found.firstCheckedInAt, by: null };
}

/**
 * Scans one ticket for the chosen performance, in one transaction (design doc 12 M5.1). The ticket row is
 * locked while it is decided, so two scanners at once get exactly one `ok` and one `duplicate`.
 */
export async function scanQr(input: ScanInput, now = new Date()): Promise<ScanOutcome> {
  const { at: scannedAt, trusted } = scanTime(input.scannedAt, now);
  if (!trusted) {
    logger.warn(
      { userId: input.userId, deviceTime: input.scannedAt.toISOString(), serverTime: now.toISOString() },
      "scan with a device clock that is off: the server's time is used",
    );
  }

  // Resolve the code: from the QR's signature, or a typed code (trusted, online v1).
  const code = input.qr !== undefined ? codeFromQr(input.qr) : input.code?.trim() || null;
  if (!code) {
    logger.warn({ userId: input.userId, performanceId: input.performanceId }, "scan refused: qr is not a signed ticket");
    return { result: "invalid" };
  }

  return db().transaction(async (tx) => {
    // The performance before the ticket, both locked: cancelling either waits for this scan, or this scan
    // sees the cancel. Shared, so scanners at the same performance do not wait on each other.
    const { timezone } = await getRegional(tx);
    const [wanted] = await tx.select().from(performance).where(eq(performance.id, input.performanceId));
    const scopeIds = wanted ? (await scanScope(tx, wanted, timezone)).map((p) => p.id) : [];
    const scope = (
      await tx.select().from(performance).where(inArray(performance.id, scopeIds)).orderBy(asc(performance.id)).for("share")
    ).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    let chosen = scope.find((p) => p.id === input.performanceId);
    let found = await loadTicket(tx, code, input.performanceId);
    if (found && chosen?.timeSlot) {
      // Any slot of the day: the ticket's own, or for a pass the one that is on now.
      const { ticketTypeId, ticketPerformanceId, passScan } = found;
      const passDates = passScan ? (await passDatesOfTypes(tx, [ticketTypeId])).get(ticketTypeId) : undefined;
      const own = scope.filter((p) => (passDates ? passDates.some((d) => d.performanceId === p.id) : p.id === ticketPerformanceId));
      const slot = own.findLast((p) => p.startsAt <= scannedAt) ?? own[0];
      if (slot && slot.id !== chosen.id) {
        chosen = slot;
        found = await loadTicket(tx, code, slot.id);
      }
    }
    if (!found) {
      const handedOut = await handOutExtra(tx, code, input.performanceId, input.userId, scannedAt);
      if (handedOut) return handedOut;
      logger.warn({ userId: input.userId, performanceId: input.performanceId }, "scan refused: unknown ticket code");
      return { result: "invalid" };
    }
    if (!chosen) throw new DomainError("performance_not_found");

    const display: ScannedTicket = {
      ticketId: found.ticketId,
      orderNumber: found.orderNumber ?? "",
      attendeeName: found.attendeeName ?? fullName(found.buyerFirstName, found.buyerLastName),
      ticketTypeName: found.ticketTypeName,
      seat: seatOf(found),
      passScan: found.passScan,
      visits: null,
    };
    const at = chosen;
    if (found.visits !== null) {
      const used = await tx.$count(checkIn, and(eq(checkIn.ticketId, found.ticketId), eq(checkIn.result, "ok")));
      display.visits = { total: found.visits, left: Math.max(0, found.visits - used) };
    }
    // Read per answer, after the change: an `ok` scan counts itself ("binnen: X / Y").
    const countsNow = async () => sumCounts(await ticketCounts(tx, scopeIds), scopeIds);
    const store = (result: Exclude<ScanResult, "invalid">, performanceId: string) =>
      tx.insert(checkIn).values({
        // The id comes from the device (design doc 03 §7), so also in this online v1.
        id: randomUUID(),
        ticketId: found.ticketId,
        performanceId,
        userId: input.userId,
        scannedAt,
        result,
      });

    const entry = entryWindow(at.startsAt, found, timezone);
    // Nobody comes in before their slot; later that day is fine.
    if (at.timeSlot && (entry.from === null || entry.from < at.startsAt)) entry.from = at.startsAt;
    const first = await firstCheckIn(tx, found, at, scope, timezone);
    const ticketFor = found.passScan && found.onChosenDate ? at.id : found.ticketPerformanceId;
    const result = decideScan({
      code,
      ticket: { status: found.status, performanceId: ticketFor, firstCheckedInAt: first?.at ?? null },
      performanceId: at.id,
      performanceCancelled: at.status === "cancelled",
      outsideHours: (entry.from !== null && scannedAt < entry.from) || (entry.until !== null && scannedAt >= entry.until),
      reentry: found.reentry,
      usedUp: display.visits?.left === 0,
    });
    if (result === "cancelled") {
      await store("cancelled", ticketFor);
      return { result, ticket: display, counts: await countsNow(), ticketStatus: found.status };
    }
    if (result === "wrong_performance") {
      // Stored against the ticket's own performance; the answer carries that performance's date.
      await store("wrong_performance", found.ticketPerformanceId);
      const dates = (await passDatesOfTypes(tx, [found.ticketTypeId])).get(found.ticketTypeId)?.filter((d) => d.status === "scheduled");
      const next = dates?.find((d) => d.startsAt >= scannedAt) ?? dates?.at(-1);
      return {
        result,
        ticket: display,
        counts: await countsNow(),
        performance: {
          id: next?.performanceId ?? found.ticketPerformanceId,
          startsAt: next?.startsAt ?? found.performanceStartsAt,
          eventTitle: found.eventTitle,
        },
      };
    }
    if (first && (result === "duplicate" || result === "reentry")) {
      await store(result, at.id);
      return { result, ticket: display, counts: await countsNow(), firstCheckedIn: first };
    }

    if (result === "no_visits_left") {
      await store(result, at.id);
      return { result, ticket: display, counts: await countsNow() };
    }

    if (result === "outside_hours") {
      await store("outside_hours", at.id);
      return { result, ticket: display, counts: await countsNow(), entry };
    }

    // `ok`: the row is locked since loadTicket, so no other scan came in between.
    if (found.firstCheckedInAt === null) await tx.update(ticket).set({ firstCheckedInAt: scannedAt }).where(eq(ticket.id, found.ticketId));
    await store("ok", at.id);
    if (display.visits) display.visits.left -= 1;
    // The performance room is followed by buyers too: ids and a time only, never personal data (design doc 12 M5.4).
    const message: CheckInMessage = { seatId: found.seatId, ticketId: found.ticketId, checkedInAt: scannedAt.toISOString() };
    // The scanners of a day with slots all listen to its first one.
    for (const id of new Set([at.id, scope[0]!.id])) await publish(performanceRoom(id), message, tx);
    // Only a confirmed order has valid tickets.
    await announceOrder(tx, found.orderId, "confirmed");
    return { result: "ok", ticket: display, counts: await countsNow(), checkedInAt: scannedAt };
  });
}

export type ScanPerformance = {
  id: string;
  eventId: string;
  eventTitle: LocalizedText;
  eventSlug: string;
  slug: string;
  startsAt: Date;
  venueName: string | null;
  /** The time slots of a day, scanned together; `startsAt` is the first one's. */
  slots: number | null;
  counts: ScanCounts;
};

/**
 * The performances to scan for (design doc 12 M5.2): events that are live around now — the box office
 * window, until six hours after the start or their later end — soonest first, each with its counts. The time slots of a day
 * are one, by its first slot.
 */
export async function listScannablePerformances(now = new Date()): Promise<ScanPerformance[]> {
  const { timezone } = await getRegional();
  const live = await db()
    .select({
      performance,
      eventId: event.id,
      eventTitle: event.title,
      eventSlug: event.slug,
      venueName: venue.name,
    })
    .from(performance)
    .innerJoin(event, eq(event.id, performance.eventId))
    .leftJoin(venue, eq(venue.id, performance.venueId))
    .where(liveAround(now))
    .orderBy(asc(performance.startsAt), asc(performance.id));
  const dayOf = (p: { eventId: string; startsAt: Date }) => `${p.eventId}/${zonedParts(p.startsAt, timezone).day}`;
  const slotEvents = [...new Set(live.filter((r) => r.performance.timeSlot).map((r) => r.eventId))];
  // All of them, also those of today that are long over: every scanner of a day has the same first one.
  const slots = slotEvents.length
    ? await db()
        .select({ id: performance.id, eventId: performance.eventId, slug: performance.slug, startsAt: performance.startsAt })
        .from(performance)
        .where(and(inArray(performance.eventId, slotEvents), eq(performance.timeSlot, true)))
        .orderBy(asc(performance.startsAt), asc(performance.id))
    : [];
  const days = Map.groupBy(slots, dayOf);
  const counts = await ticketCounts(db(), [...live.map((r) => r.performance.id), ...slots.map((s) => s.id)]);
  const byDay = Map.groupBy(live, ({ performance: p }) => (p.timeSlot ? dayOf(p) : p.id));
  return [...byDay].map(([key, [r]]) => {
    const { performance: p, ...rest } = r!;
    const day = days.get(key);
    const { id, slug, startsAt } = day?.[0] ?? p;
    return { ...rest, id, slug, startsAt, slots: day?.length ?? null, counts: sumCounts(counts, day?.map((s) => s.id) ?? [id]) };
  });
}

export type ScanSearchHit = {
  ticketId: string;
  /** The ticket's code: the scan page sends it back in POST /scan when the row is tapped. */
  code: string;
  orderNumber: string;
  attendeeName: string;
  ticketTypeName: LocalizedText;
  seat: SeatLabel;
  status: TicketStatus;
  /** For an extra (`isExtra`) when it was handed out. */
  checkedInAt: Date | null;
  isExtra: boolean;
};

/** How many rows the manual search returns at most; a whole order number gives every ticket of it, for the group at the door. */
const searchLimit = (q: string) => (/^\d{4}-\d{6,}$/.test(q) ? 10_000 : 20);

/**
 * The manual lookup at the door (design doc 12 M5.2): part of the attendee's name, the order number or
 * the ticket code — case-insensitive — within one performance, whatever the ticket's status. After the tickets the extras of
 * those buyers, to hand out.
 */
export async function searchScanTickets(performanceId: string, q: string): Promise<ScanSearchHit[]> {
  const [p] = await db().select().from(performance).where(eq(performance.id, performanceId));
  if (!p) throw new DomainError("performance_not_found");
  const scope = (await scanScope(db(), p, (await getRegional()).timezone)).map((s) => s.id);
  const pattern = containsPattern(q);
  const rows = await db()
    .select({
      ticketId: ticket.id,
      code: ticket.code,
      status: ticket.status,
      checkedInAt: checkedInAt(scope),
      orderNumber: order.number,
      attendeeName: ticket.attendeeName,
      buyerFirstName: order.buyerFirstName,
      buyerLastName: order.buyerLastName,
      ticketTypeName: ticketType.name,
      ...seatColumns,
    })
    .from(ticket)
    .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .innerJoin(ticketType, eq(ticketType.id, ticket.ticketTypeId))
    .leftJoin(seat, eq(seat.id, ticket.seatId))
    .where(
      and(
        await ticketsFor(db(), scope, true),
        or(
          ilike(order.number, pattern),
          ilike(ticket.code, pattern),
          ilike(ticket.attendeeName, pattern),
          ilike(sql`coalesce(${order.buyerFirstName}, '') || ' ' || coalesce(${order.buyerLastName}, '')`, pattern),
        ),
      ),
    )
    .orderBy(asc(order.number), asc(seat.sortOrder), asc(ticket.id))
    .limit(searchLimit(q));
  const extras = await db()
    .select({
      ticketId: extraItem.id,
      code: extraItem.code,
      status: extraItem.status,
      checkedInAt: extraItem.handedOutAt,
      orderNumber: order.number,
      buyerFirstName: order.buyerFirstName,
      buyerLastName: order.buyerLastName,
      ticketTypeName: extra.name,
    })
    .from(extraItem)
    .innerJoin(orderLine, eq(orderLine.id, extraItem.orderLineId))
    .innerJoin(extra, eq(extra.id, orderLine.extraId))
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(
      and(
        eq(extra.eventId, p.eventId),
        or(
          ilike(order.number, pattern),
          ilike(extraItem.code, pattern),
          ilike(sql`coalesce(${order.buyerFirstName}, '') || ' ' || coalesce(${order.buyerLastName}, '')`, pattern),
        ),
      ),
    )
    .orderBy(asc(order.number), asc(extraItem.id))
    .limit(searchLimit(q));
  const tickets = rows.map((r) => ({
    ticketId: r.ticketId,
    code: r.code,
    orderNumber: r.orderNumber ?? "",
    attendeeName: r.attendeeName ?? fullName(r.buyerFirstName, r.buyerLastName),
    ticketTypeName: r.ticketTypeName,
    seat: seatOf(r),
    status: r.status,
    checkedInAt: r.checkedInAt,
    isExtra: false,
  }));
  return [
    ...tickets,
    ...extras.map(({ buyerFirstName, buyerLastName, ...e }) => ({
      ...e,
      orderNumber: e.orderNumber ?? "",
      attendeeName: fullName(buyerFirstName, buyerLastName),
      seat: null,
      isExtra: true,
    })),
  ];
}
