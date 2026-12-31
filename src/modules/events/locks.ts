import { DomainError, type ErrorCode } from "@/core/errors";
import { asc, eq, inArray, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { lockRow, type Tx } from "@/db";
import { event, performance, performanceSeat, seat, ticketType } from "@/db/schema";

// Row locks of the event modules. The rule, so two staff members cannot deadlock: always lock
// the event before its children (performances, ticket types). Locking a child first and the
// event after, while someone else does it the other way round, ends in a deadlock (40P01).

export const lockEvent = (tx: Tx, id: string) => lockRow(tx, event, id, "event_not_found");

/**
 * How a performance is locked before its seats. A buyer has seats locked first and then writes order lines or tickets,
 * which point at the performance: a plain `for update` would make them wait for it, and end in a deadlock.
 */
export const PERFORMANCE_LOCK = "no key update";

/**
 * Locks seats of performances, always in the same order (by seat, then performance: a subscription takes one on several), so two requests for the same seats cannot deadlock:
 * before every change of `performance_seat`. What another transaction changed meanwhile no longer matches `where`.
 */
export const lockSeats = (tx: Tx, where: SQL | undefined) =>
  tx
    .select({
      performanceId: performanceSeat.performanceId,
      seatId: performanceSeat.seatId,
      key: seat.seatKey,
      blockReason: performanceSeat.blockReason,
    })
    .from(performanceSeat)
    .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
    .where(where)
    .orderBy(asc(performanceSeat.seatId), asc(performanceSeat.performanceId))
    .for("update", { of: [performanceSeat] });

/** The event of a child row, locked first; then the child itself. */
async function lockWithEvent<T extends PgTable & { id: PgColumn; eventId: PgColumn }>(
  tx: Tx,
  child: T,
  id: string,
  notFound: ErrorCode,
  strength?: typeof PERFORMANCE_LOCK,
) {
  const [parent] = await tx
    .select()
    .from(event)
    .where(
      inArray(
        event.id,
        tx
          .select({ id: child.eventId })
          .from(child as PgTable)
          .where(eq(child.id, id)),
      ),
    )
    .for("update");
  if (!parent) throw new DomainError(notFound);
  return { event: parent, row: await lockRow(tx, child, id, notFound, strength) };
}

/** A performance and its event, both locked (event first). */
export async function lockPerformance(tx: Tx, id: string) {
  const { event: parent, row } = await lockWithEvent(tx, performance, id, "performance_not_found", PERFORMANCE_LOCK);
  return { performance: row, event: parent };
}

/** A ticket type and its event, both locked (event first). */
export async function lockTicketType(tx: Tx, id: string) {
  const { event: parent, row } = await lockWithEvent(tx, ticketType, id, "ticket_type_not_found");
  return { ticketType: row, event: parent };
}
