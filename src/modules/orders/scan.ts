import { randomUUID } from "node:crypto";
import { containsPattern } from "@/core/text";
import { and, asc, count, eq, gte, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { LIVE_WINDOW_MS } from "@/core/events";
import { type CheckInResult, type TicketStatus } from "@/core/orders";
import { type CheckInMessage } from "@/core/live-seats";
import { performanceRoom } from "@/core/security/realtime-rooms";
import { type LocalizedText } from "@/core/text";
import { db, type Reader, type Tx } from "@/db";
import { checkIn, event, order, orderLine, performance, seat, ticket, ticketType, user, venue } from "@/db/schema";
import { publish } from "@/modules/realtime/hub";
import { logger } from "@/server/logger";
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

export type SeatLabel = { groupKind: string; groupLabel: string; label: string } | null;

/** What the scanner's screen shows about the ticket (never the code or the signature). */
export type ScannedTicket = {
  ticketId: string;
  orderNumber: string;
  attendeeName: string;
  ticketTypeName: LocalizedText;
  seat: SeatLabel;
};

/** "Binnen: X / Y" for the chosen performance: valid tickets, and how many of them are in. */
export type ScanCounts = { checkedIn: number; valid: number };

/** What the performance room hears on a first scan (design doc 12 M5.4); the shape lives in core, so client code can read it too. */
export type CheckInLiveMessage = CheckInMessage;

export type ScanOutcome =
  | { result: "invalid" }
  | { result: "ok"; ticket: ScannedTicket; counts: ScanCounts; checkedInAt: Date }
  | { result: "duplicate"; ticket: ScannedTicket; counts: ScanCounts; firstCheckedIn: { at: Date; by: string | null } }
  | {
      result: "wrong_performance";
      ticket: ScannedTicket;
      counts: ScanCounts;
      /** The performance the ticket is actually for. */
      performance: { id: string; startsAt: Date; eventTitle: LocalizedText };
    }
  | { result: "cancelled"; ticket: ScannedTicket; counts: ScanCounts; ticketStatus: TicketStatus };

/**
 * The result of a scan from what is known before the ticket row is locked, in the order of
 * design doc 12 M5.1: first the code and the ticket, then the status, the performance, the first scan.
 * Pure, so the unit tests cover the mapping.
 */
export function decideScan(args: {
  code: string | null;
  ticket: { status: TicketStatus; performanceId: string; firstCheckedInAt: Date | null } | null;
  performanceId: string;
  /** The chosen performance was cancelled: its tickets no longer go in, though they stay valid for refunds. */
  performanceCancelled?: boolean;
}): ScanResult {
  if (!args.code || !args.ticket) return "invalid";
  if (args.ticket.status !== "valid") return "cancelled";
  if (args.ticket.performanceId !== args.performanceId) return "wrong_performance";
  if (args.performanceCancelled) return "cancelled";
  if (args.ticket.firstCheckedInAt !== null) return "duplicate";
  return "ok";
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
  eventTitle: LocalizedText;
};

async function loadTicket(tx: Tx, code: string): Promise<TicketRow | null> {
  const [found] = await tx
    .select({
      ticketId: ticket.id,
      status: ticket.status,
      ticketPerformanceId: ticket.performanceId,
      seatId: ticket.seatId,
      firstCheckedInAt: ticket.firstCheckedInAt,
      orderNumber: order.number,
      attendeeName: ticket.attendeeName,
      buyerFirstName: order.buyerFirstName,
      buyerLastName: order.buyerLastName,
      ticketTypeName: ticketType.name,
      groupKind: seat.groupKind,
      groupLabel: seat.groupLabel,
      label: seat.label,
      performanceStartsAt: performance.startsAt,
      eventTitle: event.title,
    })
    .from(ticket)
    .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .innerJoin(ticketType, eq(ticketType.id, ticket.ticketTypeId))
    .innerJoin(performance, eq(performance.id, ticket.performanceId))
    .innerJoin(event, eq(event.id, performance.eventId))
    .leftJoin(seat, eq(seat.id, ticket.seatId))
    .where(eq(ticket.code, code))
    // Decided under the lock: a cancel or refund that commits meanwhile is seen, not overwritten by an `ok`.
    .for("update", { of: ticket });
  return found ?? null;
}

/** The valid and checked-in ticket counts of each given performance, in one query. */
async function countsByPerformance(reader: Reader, performanceIds: readonly string[]): Promise<Map<string, ScanCounts>> {
  if (performanceIds.length === 0) return new Map();
  const rows = await reader
    .select({ performanceId: ticket.performanceId, valid: count(), checkedIn: count(ticket.firstCheckedInAt) })
    .from(ticket)
    .where(and(inArray(ticket.performanceId, [...performanceIds]), eq(ticket.status, "valid")))
    .groupBy(ticket.performanceId);
  return new Map(rows.map((r) => [r.performanceId, { valid: r.valid, checkedIn: r.checkedIn }]));
}

async function scanCounts(tx: Tx, performanceId: string): Promise<ScanCounts> {
  return (await countsByPerformance(tx, [performanceId])).get(performanceId) ?? { valid: 0, checkedIn: 0 };
}

/** When and by whom the ticket first went in: the first `ok` row (the one that set `first_checked_in_at`). */
async function firstCheckIn(tx: Tx, found: { ticketId: string; firstCheckedInAt: Date | null }): Promise<{ at: Date; by: string | null }> {
  const [row] = await tx
    .select({ at: checkIn.scannedAt, by: user.name })
    .from(checkIn)
    .leftJoin(user, eq(user.id, checkIn.userId))
    .where(and(eq(checkIn.ticketId, found.ticketId), eq(checkIn.result, "ok")))
    .orderBy(asc(checkIn.scannedAt), asc(checkIn.id))
    .limit(1);
  // `first_checked_in_at` is only ever set together with an `ok` row, so that row is here; the
  // fallback is for a ticket checked in before this table existed.
  return row ?? { at: found.firstCheckedInAt ?? new Date(0), by: null };
}

/**
 * Scans one ticket for the chosen performance, in one transaction (design doc 12 M5.1). The `UPDATE ...
 * WHERE first_checked_in_at IS NULL` inside the locked row decides `ok` vs `duplicate`, so two
 * scanners at once get exactly one of each.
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
      .select({ id: performance.id, status: performance.status })
      .from(performance)
      .where(eq(performance.id, input.performanceId))
      .for("share");
    const found = await loadTicket(tx, code);
    if (!found) {
      logger.warn({ userId: input.userId, performanceId: input.performanceId }, "scan refused: unknown ticket code");
      return { result: "invalid" };
    }
    if (!chosen) throw new DomainError("performance_not_found");

    const display: ScannedTicket = {
      ticketId: found.ticketId,
      orderNumber: found.orderNumber ?? "",
      attendeeName: found.attendeeName ?? `${found.buyerFirstName ?? ""} ${found.buyerLastName ?? ""}`.trim(),
      ticketTypeName: found.ticketTypeName,
      seat: found.groupKind ? { groupKind: found.groupKind, groupLabel: found.groupLabel!, label: found.label! } : null,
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

    const result = decideScan({
      code,
      ticket: { status: found.status, performanceId: found.ticketPerformanceId, firstCheckedInAt: found.firstCheckedInAt },
      performanceId: input.performanceId,
      performanceCancelled: chosen.status === "cancelled",
    });
    if (result === "cancelled") {
      await store("cancelled", found.ticketPerformanceId);
      return { result, ticket: display, counts: await countsNow(), ticketStatus: found.status };
    }
    if (result === "wrong_performance") {
      // Stored against the ticket's own performance; the answer carries that performance's date.
      await store("wrong_performance", found.ticketPerformanceId);
      return {
        result,
        ticket: display,
        counts: await countsNow(),
        performance: { id: found.ticketPerformanceId, startsAt: found.performanceStartsAt, eventTitle: found.eventTitle },
      };
    }
    if (result === "duplicate") {
      await store("duplicate", input.performanceId);
      return { result, ticket: display, counts: await countsNow(), firstCheckedIn: await firstCheckIn(tx, found) };
    }

    // `ok`: the row is locked since loadTicket; the conditional update (only when first_checked_in_at is
    // still null) keeps two scans at once to exactly one `ok`.
    const won = await tx
      .update(ticket)
      .set({ firstCheckedInAt: scannedAt })
      .where(and(eq(ticket.id, found.ticketId), isNull(ticket.firstCheckedInAt)))
      .returning({ at: ticket.firstCheckedInAt });
    if (won.length === 0) {
      await store("duplicate", input.performanceId);
      return { result: "duplicate", ticket: display, counts: await countsNow(), firstCheckedIn: await firstCheckIn(tx, found) };
    }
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
 * window, until six hours after the start — soonest first, each with its counts.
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
    .where(
      and(
        inArray(event.status, ["published", "closed"]),
        eq(performance.status, "scheduled"),
        gte(performance.startsAt, new Date(now.getTime() - LIVE_WINDOW_MS)),
      ),
    )
    .orderBy(asc(performance.startsAt), asc(performance.id));
  const counts = await countsByPerformance(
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
  checkedInAt: Date | null;
};

/** How many rows the manual search returns at most. */
const SEARCH_LIMIT = 20;

/**
 * The manual lookup at the door (design doc 12 M5.2): part of the attendee's name, the order number or
 * the ticket code — case-insensitive — within one performance, whatever the ticket's status.
 */
export async function searchScanTickets(performanceId: string, q: string): Promise<ScanSearchHit[]> {
  const [p] = await db().select({ id: performance.id }).from(performance).where(eq(performance.id, performanceId));
  if (!p) throw new DomainError("performance_not_found");
  const pattern = containsPattern(q);
  const rows = await db()
    .select({
      ticketId: ticket.id,
      code: ticket.code,
      status: ticket.status,
      checkedInAt: ticket.firstCheckedInAt,
      orderNumber: order.number,
      attendeeName: ticket.attendeeName,
      buyerFirstName: order.buyerFirstName,
      buyerLastName: order.buyerLastName,
      ticketTypeName: ticketType.name,
      groupKind: seat.groupKind,
      groupLabel: seat.groupLabel,
      label: seat.label,
    })
    .from(ticket)
    .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .innerJoin(ticketType, eq(ticketType.id, ticket.ticketTypeId))
    .leftJoin(seat, eq(seat.id, ticket.seatId))
    .where(
      and(
        eq(ticket.performanceId, performanceId),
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
  return rows.map((r) => ({
    ticketId: r.ticketId,
    code: r.code,
    orderNumber: r.orderNumber ?? "",
    attendeeName: r.attendeeName ?? `${r.buyerFirstName ?? ""} ${r.buyerLastName ?? ""}`.trim(),
    ticketTypeName: r.ticketTypeName,
    seat: r.groupKind ? { groupKind: r.groupKind, groupLabel: r.groupLabel!, label: r.label! } : null,
    status: r.status,
    checkedInAt: r.checkedInAt,
  }));
}
