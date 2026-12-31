import { and, desc, eq, ilike, sql } from "drizzle-orm";
import { containsPattern } from "@/core/text";
import { createRateLimiter } from "@/core/security/throttle";
import { db } from "@/db";
import { event, order, orderLine, performance, ticket } from "@/db/schema";
import { logger } from "@/server/logger";
import { processState } from "@/server/process-state";
import { mailConfirmation } from "./confirm";
import { liveAround, ticketsFor } from "./shared";

/** More coming orders than this for one address is no buyer who lost a mail. */
const MAX_ORDERS = 10;
// Per address, so nobody floods an inbox from many places; the API limits what one visitor asks.
const perAddress = processState("lost-tickets.per-address", () => createRateLimiter({ limit: 3, windowMs: 60 * 60 * 1000 }));

/**
 * Sends the confirmation (tickets and link) of every order of this address for a date that is still to come or on now, to the
 * address on the order. The caller must not tell whether there was one. `email` is normalized.
 */
export async function sendLostTickets(email: string, now = new Date()): Promise<void> {
  if (perAddress.isBlocked(email)) {
    logger.warn("lost tickets: too many requests for one address, no mail sent");
    return;
  }
  perAddress.hit(email);
  const live = await db()
    .select({ id: performance.id })
    .from(performance)
    .innerJoin(event, eq(event.id, performance.eventId))
    .where(liveAround(now));
  if (live.length === 0) return;
  const forLive = await ticketsFor(
    db(),
    live.map((p) => p.id),
    true,
  );
  const orders = await db()
    .selectDistinct({ id: order.id, confirmedAt: order.confirmedAt })
    .from(order)
    .innerJoin(orderLine, eq(orderLine.orderId, order.id))
    .innerJoin(ticket, eq(ticket.orderLineId, orderLine.id))
    .where(
      and(
        // The box office keeps an address as typed. `ilike` narrows it down with the search index, `lower` decides.
        ilike(order.buyerEmail, containsPattern(email)),
        eq(sql`lower(${order.buyerEmail})`, email),
        eq(order.status, "confirmed"),
        eq(ticket.status, "valid"),
        forLive,
      ),
    )
    .orderBy(desc(order.confirmedAt))
    .limit(MAX_ORDERS);
  await db().transaction(async (tx) => {
    for (const { id } of orders) await mailConfirmation(tx, id);
  });
}
