import { and, eq, isNull, lte } from "drizzle-orm";
import { type Tx } from "@/db";
import { performance, waitingListEntry } from "@/db/schema";
import { placesOf } from "./places";

// Places that come free on a date with a waiting list are for who waits: until they are offered (src/modules/waiting-list,
// every minute), other buyers cannot take them. In events, because holding places asks this.

/** Whether places on this date are first for someone waiting. The caller holds the locks it takes places with. */
export async function keptForWaiting(tx: Tx, performanceId: string, now: Date): Promise<boolean> {
  const waits = and(
    eq(waitingListEntry.performanceId, performanceId),
    eq(waitingListEntry.status, "waiting"),
    isNull(waitingListEntry.skippedAt),
  );
  const [anyone] = await tx.select({ id: waitingListEntry.id }).from(waitingListEntry).where(waits).limit(1);
  if (!anyone) return false;
  const [row] = await tx
    .select({ id: performance.id, capacity: performance.capacity, seatingPlanId: performance.seatingPlanId })
    .from(performance)
    .where(eq(performance.id, performanceId));
  const free = (await placesOf(tx, [row!], now)).get(performanceId)!.free;
  if (free === Infinity) return true;
  const [fits] = await tx
    .select({ id: waitingListEntry.id })
    .from(waitingListEntry)
    .where(and(waits, lte(waitingListEntry.quantity, free)))
    .limit(1);
  return !!fits;
}
