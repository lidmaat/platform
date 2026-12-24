import { type SeatStatus } from "@/core/events";
import { type LiveSeatsMessage, splitSeatChanges } from "@/core/live-seats";
import { performanceSeat } from "@/db/schema";
import { performanceRoom } from "@/core/security/realtime-rooms";
import { type Tx } from "@/db";
import { MAX_PAYLOAD_BYTES, publish } from "@/modules/realtime/hub";
import { sql, type SQL } from "drizzle-orm";
import { lockSeats } from "./locks";
import { standingOfPerformance } from "./places";

/**
 * Tells everyone following a performance which seats changed, once this transaction commits.
 * The message carries how the performance stands, read here so it includes this change.
 */
export async function announceSeatChanges(
  tx: Tx,
  performanceId: string,
  changes: Record<string, SeatStatus>,
  now = new Date(),
): Promise<void> {
  if (Object.keys(changes).length === 0) return;
  const { availability, freePlaces } = await standingOfPerformance(tx, performanceId, now);
  const room = performanceRoom(performanceId);
  // As many seats per message as fit under the NOTIFY limit, after the room name that publish() puts in front.
  const maxBytes = MAX_PAYLOAD_BYTES - Buffer.byteLength(`${room}\n`);
  for (const message of splitSeatChanges(changes, { availability, freePlaces }, maxBytes)) await publish(room, message, tx);
}

export type FreedSeat = { performanceId: string; seatId: string; key: string; status: SeatStatus };

/**
 * Takes the seats of a basket or order from it: for sale again, or blocked again when they were kept for someone
 * (`renewalBlock`). `where` is on `performance_seat` only. The caller announces it (`announceSeats`) once the lines are gone.
 */
export async function freeSeats(tx: Tx, where: SQL | undefined): Promise<FreedSeat[]> {
  const locked = await lockSeats(tx, where);
  if (locked.length === 0) return [];
  const freed = await tx
    .update(performanceSeat)
    .set({
      status: sql`(case when ${performanceSeat.blockReason} is null then 'available' else 'blocked' end)::seat_status`,
      orderId: null,
      holdExpiresAt: null,
    })
    .where(where)
    .returning({ performanceId: performanceSeat.performanceId, seatId: performanceSeat.seatId, status: performanceSeat.status });
  const id = (s: { performanceId: string; seatId: string }) => `${s.performanceId}/${s.seatId}`;
  const statusOf = new Map(freed.map((s) => [id(s), s.status]));
  return locked.map((s) => ({ ...s, status: statusOf.get(id(s))! }));
}

/** `announceSeatChanges` for seats of several performances, in a fixed order. */
export async function announceSeats(
  tx: Tx,
  seats: readonly Pick<FreedSeat, "performanceId" | "key" | "status">[],
  now: Date,
): Promise<void> {
  const byPerformance = Map.groupBy(seats, (s) => s.performanceId);
  for (const [performanceId, group] of [...byPerformance].sort(([a], [b]) => a.localeCompare(b)))
    await announceSeatChanges(tx, performanceId, Object.fromEntries(group.map((s) => [s.key, s.status])), now);
}

/** Tells followers how many free places (no seat) are left, once this transaction commits. */
export async function announcePlaces(tx: Tx, performanceId: string, now = new Date()): Promise<void> {
  const { availability, freePlaces } = await standingOfPerformance(tx, performanceId, now);
  const message: LiveSeatsMessage = { changes: {}, availability, freePlaces };
  await publish(performanceRoom(performanceId), message, tx);
}
