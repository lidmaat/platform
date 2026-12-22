import { DomainError, type ErrorCode } from "@/core/errors";
import { eq, inArray } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { lockRow, type Tx } from "@/db";
import { event, performance, ticketType } from "@/db/schema";

// Row locks of the event modules. The rule, so two staff members cannot deadlock: always lock
// the event before its children (performances, ticket types). Locking a child first and the
// event after, while someone else does it the other way round, ends in a deadlock (40P01).

export const lockEvent = (tx: Tx, id: string) => lockRow(tx, event, id, "event_not_found");

/** The event of a child row, locked first; then the child itself. */
async function lockWithEvent<T extends PgTable & { id: PgColumn; eventId: PgColumn }>(tx: Tx, child: T, id: string, notFound: ErrorCode) {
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
  return { event: parent, row: await lockRow(tx, child, id, notFound) };
}

/** A performance and its event, both locked (event first). */
export async function lockPerformance(tx: Tx, id: string) {
  const { event: parent, row } = await lockWithEvent(tx, performance, id, "performance_not_found");
  return { performance: row, event: parent };
}

/** A ticket type and its event, both locked (event first). */
export async function lockTicketType(tx: Tx, id: string) {
  const { event: parent, row } = await lockWithEvent(tx, ticketType, id, "ticket_type_not_found");
  return { ticketType: row, event: parent };
}
