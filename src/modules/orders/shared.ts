import { randomBytes } from "node:crypto";
import { and, count, countDistinct, eq, gte, inArray, notInArray, or, sql, type SQL } from "drizzle-orm";
import { LIVE_WINDOW_MS } from "@/core/events";
import { type OrderStatus } from "@/core/orders";
import { orderRoom } from "@/core/security/realtime-rooms";
import { type Reader, type Tx } from "@/db";
import { checkIn, event, performance, seat, ticket, ticketType } from "@/db/schema";
import { passesOn } from "@/modules/events/places";
import { publish } from "@/modules/realtime/hub";

// What the files of this module share: the secrets of orders and tickets, telling an open order page that its order
// changed, and the parts of a query on tickets that every list has.

/** A ticket's code: unguessable, short enough for a QR code (the signed code for the QR comes with the PDF). */
export const newTicketCode = (): string => randomBytes(12).toString("base64url");

/** What the order's secret is sealed for (`order.access_token_sealed`, src/server/seal.ts). */
export const ORDER_TOKEN_PURPOSE = "order-token";

/** What the buyer's order page hears (design doc 02 §2.5): the page reads the rest from the server. */
type OrderLiveMessage = { status: OrderStatus };

/** Tells the buyer's open order page that the order changed, once this transaction commits. */
export async function announceOrder(tx: Tx, orderId: string, status: OrderStatus): Promise<void> {
  const message: OrderLiveMessage = { status };
  await publish(orderRoom(orderId), message, tx);
}

/** "Row F, seat 12" is built from these by the page; null for a place without a seat. */
export type SeatLabel = { groupKind: string; groupLabel: string; label: string } | null;

/** The columns `seatOf` reads, for a query that (left) joins `seat`. */
export const seatColumns = { groupKind: seat.groupKind, groupLabel: seat.groupLabel, label: seat.label };

export const seatOf = (s: { groupKind: string | null; groupLabel: string | null; label: string | null }): SeatLabel =>
  s.groupKind ? { groupKind: s.groupKind, groupLabel: s.groupLabel!, label: s.label! } : null;

export const fullName = (first: string | null, last: string | null): string => `${first ?? ""} ${last ?? ""}`.trim();

/** Performances of a running event that are still to come or on now: until six hours after the start, or their end when that is later. */
export const liveAround = (now: Date) =>
  and(
    inArray(event.status, ["published", "closed"]),
    eq(performance.status, "scheduled"),
    or(gte(performance.startsAt, new Date(now.getTime() - LIVE_WINDOW_MS)), gte(performance.endsAt, now)),
  );

/** Which tickets are for this performance: its own, and the passes that are valid on it. */
export async function ticketsFor(q: Reader, performanceId: string): Promise<SQL> {
  const passes = (await passesOn(q, [performanceId])).map((p) => p.ticketTypeId);
  const own = eq(ticket.performanceId, performanceId);
  return passes.length ? or(own, inArray(ticket.ticketTypeId, passes))! : own;
}

/**
 * When a ticket (joined with its type) went in at this performance. A pass that is scanned once is in on all its dates
 * from then on; the others start again on each.
 */
export const checkedInAt = (performanceId: string) =>
  sql<Date | null>`case when coalesce(${ticketType.passScan}, 'once') = 'once' then ${ticket.firstCheckedInAt}
    else (select min(c.scanned_at) from ${checkIn} c where c.ticket_id = ${ticket.id} and c.performance_id = ${performanceId} and c.result = 'ok') end`.mapWith(
    ticket.firstCheckedInAt,
  );

/** The valid and checked-in tickets of each of these performances; a pass counts on each of its dates (see `checkedInAt`). */
export async function ticketCounts(
  q: Reader,
  performanceIds: readonly string[],
): Promise<Map<string, { valid: number; checkedIn: number }>> {
  if (performanceIds.length === 0) return new Map();
  const ids = [...performanceIds];
  const passes = await passesOn(q, ids);
  const passIds = [...new Set(passes.map((p) => p.ticketTypeId))];
  const numbers = { valid: count(), checkedIn: count(ticket.firstCheckedInAt) };
  const rows = await q
    .select({ id: ticket.performanceId, ...numbers })
    .from(ticket)
    .where(
      and(
        inArray(ticket.performanceId, ids),
        passIds.length ? notInArray(ticket.ticketTypeId, passIds) : undefined,
        eq(ticket.status, "valid"),
      ),
    )
    .groupBy(ticket.performanceId);
  const result = new Map(rows.map(({ id, ...n }) => [id, n]));
  if (passIds.length === 0) return result;

  const ofType = and(inArray(ticket.ticketTypeId, passIds), eq(ticket.status, "valid"));
  const sold = await q
    .select({ id: ticket.ticketTypeId, ...numbers })
    .from(ticket)
    .where(ofType)
    .groupBy(ticket.ticketTypeId);
  const scanned = await q
    .select({ id: ticket.ticketTypeId, performanceId: checkIn.performanceId, n: countDistinct(ticket.id) })
    .from(checkIn)
    .innerJoin(ticket, eq(ticket.id, checkIn.ticketId))
    .where(and(ofType, inArray(checkIn.performanceId, ids), eq(checkIn.result, "ok")))
    .groupBy(ticket.ticketTypeId, checkIn.performanceId);
  for (const p of passes) {
    const n = sold.find((s) => s.id === p.ticketTypeId);
    if (!n) continue;
    const here = scanned.find((s) => s.id === p.ticketTypeId && s.performanceId === p.performanceId)?.n ?? 0;
    const before = result.get(p.performanceId) ?? { valid: 0, checkedIn: 0 };
    result.set(p.performanceId, {
      valid: before.valid + n.valid,
      checkedIn: before.checkedIn + (p.passScan === "once" ? n.checkedIn : here),
    });
  }
  return result;
}
