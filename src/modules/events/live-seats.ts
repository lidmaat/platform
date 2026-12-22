import { type SeatStatus } from "@/core/events";
import { type LiveSeatsMessage, splitSeatChanges } from "@/core/live-seats";
import { performanceRoom } from "@/core/security/realtime-rooms";
import { type Tx } from "@/db";
import { MAX_PAYLOAD_BYTES, publish } from "@/modules/realtime/hub";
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

/** Tells followers how many free places (no seat) are left, once this transaction commits. */
export async function announcePlaces(tx: Tx, performanceId: string, now = new Date()): Promise<void> {
  const { availability, freePlaces } = await standingOfPerformance(tx, performanceId, now);
  const message: LiveSeatsMessage = { changes: {}, availability, freePlaces };
  await publish(performanceRoom(performanceId), message, tx);
}
