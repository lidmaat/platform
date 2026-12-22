import { inArray, type SQL } from "drizzle-orm";
import { type Reader } from "@/db";
import { orderLine } from "@/db/schema";

// Whether anything was ordered of an event, a date or a ticket type: what staff may still change depends
// on it. Reads only the tables, like ./places.ts, so the events module does not depend on orders.

/**
 * Whether any order line matches: of an order (also a cancelled one, which is kept) or of a basket. Orders
 * and baskets that ran out lose their lines. The caller holds the event's lock.
 */
export async function hasOrderLines(q: Reader, where: SQL): Promise<boolean> {
  const rows = await q.select({ id: orderLine.id }).from(orderLine).where(where).limit(1);
  return rows.length > 0;
}

/** The same, for the lines of these performances. */
export const performancesHaveOrders = async (q: Reader, performanceIds: readonly string[]): Promise<boolean> =>
  performanceIds.length > 0 && hasOrderLines(q, inArray(orderLine.performanceId, [...performanceIds]));
