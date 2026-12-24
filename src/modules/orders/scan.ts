import { randomUUID } from "node:crypto";
import { containsPattern, type LocalizedText } from "@/core/text";
import { and, asc, eq, ilike, or, sql } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { entryWindow, type PassScan } from "@/core/events";
import { zonedParts } from "@/core/time";
import { type CheckInResult, type TicketStatus } from "@/core/orders";
import { type CheckInMessage } from "@/core/live-seats";
import { performanceRoom } from "@/core/security/realtime-rooms";
import { db, type Tx } from "@/db";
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
import { checkedInAt, fullName, liveAround, seatColumns, type SeatLabel, seatOf, ticketCounts, ticketsFor } from "./shared";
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
}): ScanResult {
  if (!args.code || !args.ticket) return "invalid";
  if (args.ticket.status !== "valid") return "cancelled";
  if (args.ticket.performanceId !== args.performanceId) return "wrong_performance";
  if (args.performanceCancelled) return "cancelled";
  const wasIn = args.ticket.firstCheckedInAt !== null;
  if (wasIn && !args.reentry) return "duplicate";
  if (args.outsideHours) return "outside_hours";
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
  /** Set when the ticket type has chosen dates and the scanned performance is one of them. */
  onChosenDate: string | null;
  seatId: string | null;
  firstCheckedInAt: Date | null;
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
      onChosenDate: ticketTypePerformance.performanceId,
      seatId: ticket.seatId,
      firstCheckedInAt: ticket.firstCheckedInAt,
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

async function scanCounts(tx: Tx, performanceId: string): Promise<ScanCounts> {
  return (await ticketCounts(tx, [performanceId])).get(performanceId) ?? { valid: 0, checkedIn: 0 };
}

/**
 * When and by whom the ticket first went in, as far as it counts for this performance: null when it may still go in. A
 * pass goes in again every day or date (`passScan`); any other ticket once.
 */
async function firstCheckIn(
  tx: Tx,
  found: Pick<TicketRow, "ticketId" | "firstCheckedInAt" | "passScan">,
  chosen: { id: string; startsAt: Date },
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
    found.passScan === "per_date"
      ? r.performanceId === chosen.id
      : found.passScan === "per_day"
        ? dayOf(r.startsAt) === dayOf(chosen.startsAt)
        : true;
  const row = rows.find(counts);
  if (row) return { at: row.at, by: row.by };
  if (found.passScan === "per_date" || found.passScan === "per_day") return null;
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
    const [chosen] = await tx
      .select({ id: performance.id, status: performance.status, startsAt: performance.startsAt })
      .from(performance)
      .where(eq(performance.id, input.performanceId))
      .for("share");
    const found = await loadTicket(tx, code, input.performanceId);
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
    };
    // Read per answer, after the change: an `ok` scan counts itself ("binnen: X / Y").
    const countsNow = () => scanCounts(tx, input.performanceId);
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

    const { timezone } = await getRegional(tx);
    const entry = entryWindow(chosen.startsAt, found, timezone);
    const first = await firstCheckIn(tx, found, chosen, timezone);
    const ticketFor = found.passScan && found.onChosenDate ? chosen.id : found.ticketPerformanceId;
    const result = decideScan({
      code,
      ticket: { status: found.status, performanceId: ticketFor, firstCheckedInAt: first?.at ?? null },
      performanceId: input.performanceId,
      performanceCancelled: chosen.status === "cancelled",
      outsideHours: (entry.from !== null && scannedAt < entry.from) || (entry.until !== null && scannedAt >= entry.until),
      reentry: found.reentry,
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
      await store(result, input.performanceId);
      return { result, ticket: display, counts: await countsNow(), firstCheckedIn: first };
    }

    if (result === "outside_hours") {
      await store("outside_hours", input.performanceId);
      return { result, ticket: display, counts: await countsNow(), entry };
    }

    // `ok`: the row is locked since loadTicket, so no other scan came in between.
    if (found.firstCheckedInAt === null) await tx.update(ticket).set({ firstCheckedInAt: scannedAt }).where(eq(ticket.id, found.ticketId));
    await store("ok", input.performanceId);
    // The performance room is followed by buyers too: ids and a time only, never personal data (design doc 12 M5.4).
    const message: CheckInMessage = { seatId: found.seatId, ticketId: found.ticketId, checkedInAt: scannedAt.toISOString() };
    await publish(performanceRoom(input.performanceId), message, tx);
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
  counts: ScanCounts;
};

/**
 * The performances to scan for (design doc 12 M5.2): events that are live around now — the box office
 * window, until six hours after the start or their later end — soonest first, each with its counts.
 */
export async function listScannablePerformances(now = new Date()): Promise<ScanPerformance[]> {
  const rows = await db()
    .select({
      id: performance.id,
      eventId: event.id,
      eventTitle: event.title,
      eventSlug: event.slug,
      slug: performance.slug,
      startsAt: performance.startsAt,
      venueName: venue.name,
    })
    .from(performance)
    .innerJoin(event, eq(event.id, performance.eventId))
    .leftJoin(venue, eq(venue.id, performance.venueId))
    .where(liveAround(now))
    .orderBy(asc(performance.startsAt), asc(performance.id));
  const counts = await ticketCounts(
    db(),
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({ ...r, counts: counts.get(r.id) ?? { valid: 0, checkedIn: 0 } }));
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

/** How many rows the manual search returns at most. */
const SEARCH_LIMIT = 20;

/**
 * The manual lookup at the door (design doc 12 M5.2): part of the attendee's name, the order number or
 * the ticket code — case-insensitive — within one performance, whatever the ticket's status. After the tickets the extras of
 * those buyers, to hand out.
 */
export async function searchScanTickets(performanceId: string, q: string): Promise<ScanSearchHit[]> {
  const [p] = await db()
    .select({ id: performance.id, eventId: performance.eventId })
    .from(performance)
    .where(eq(performance.id, performanceId));
  if (!p) throw new DomainError("performance_not_found");
  const pattern = containsPattern(q);
  const rows = await db()
    .select({
      ticketId: ticket.id,
      code: ticket.code,
      status: ticket.status,
      checkedInAt: checkedInAt(performanceId),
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
        await ticketsFor(db(), performanceId),
        or(
          ilike(order.number, pattern),
          ilike(ticket.code, pattern),
          ilike(ticket.attendeeName, pattern),
          ilike(sql`coalesce(${order.buyerFirstName}, '') || ' ' || coalesce(${order.buyerLastName}, '')`, pattern),
        ),
      ),
    )
    .orderBy(asc(order.number), asc(seat.sortOrder), asc(ticket.id))
    .limit(SEARCH_LIMIT);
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
    .limit(SEARCH_LIMIT);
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
