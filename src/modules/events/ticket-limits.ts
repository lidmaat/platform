import { asc, eq, inArray } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import { resolveText } from "@/core/text";
import { db, type Reader, type Tx } from "@/db";
import { ticketLimit, ticketLimitType, ticketType } from "@/db/schema";
import { recordChange } from "@/modules/audit";
import { lockEvent } from "./locks";

// Ticket types of an event with a maximum per date together, next to each one's own `maxPerPerformance`.

export type TicketLimit = { maxPerPerformance: number; ticketTypeIds: string[] };

export async function listTicketLimits(eventId: string, q: Reader = db()): Promise<TicketLimit[]> {
  const rows = await q
    .select({ id: ticketLimit.id, max: ticketLimit.maxPerPerformance, ticketTypeId: ticketLimitType.ticketTypeId })
    .from(ticketLimit)
    .innerJoin(ticketLimitType, eq(ticketLimitType.limitId, ticketLimit.id))
    .where(eq(ticketLimit.eventId, eventId))
    .orderBy(asc(ticketLimit.id), asc(ticketLimitType.ticketTypeId));
  return [...Map.groupBy(rows, (r) => r.id).values()].map((own) => ({
    maxPerPerformance: own[0]!.max,
    ticketTypeIds: own.map((r) => r.ticketTypeId),
  }));
}

/** Replaces all of them. */
export async function saveTicketLimits(eventId: string, limits: readonly TicketLimit[], actor: Actor): Promise<TicketLimit[]> {
  return db().transaction(async (tx) => {
    const parent = await lockEvent(tx, eventId);
    const types = await tx.select({ id: ticketType.id, name: ticketType.name }).from(ticketType).where(eq(ticketType.eventId, eventId));
    const names = new Map(types.map((t) => [t.id, resolveText(t.name, "nl", "nl")]));
    for (const l of limits)
      if (
        new Set(l.ticketTypeIds).size !== l.ticketTypeIds.length ||
        l.ticketTypeIds.length < 2 ||
        !l.ticketTypeIds.every((id) => names.has(id))
      )
        throw new DomainError("ticket_limit_types_invalid");
    const readable = (list: readonly TicketLimit[]) =>
      list.map((l) => `${l.ticketTypeIds.map((id) => names.get(id)).join(" + ")}: ${l.maxPerPerformance}`);
    const before = await listTicketLimits(eventId, tx);
    await tx.delete(ticketLimit).where(eq(ticketLimit.eventId, eventId));
    if (limits.length) {
      const rows = await tx
        .insert(ticketLimit)
        .values(limits.map((l) => ({ eventId, maxPerPerformance: l.maxPerPerformance })))
        .returning({ id: ticketLimit.id });
      await tx
        .insert(ticketLimitType)
        .values(limits.flatMap((l, i) => l.ticketTypeIds.map((ticketTypeId) => ({ limitId: rows[i]!.id, ticketTypeId }))));
    }
    const after = await listTicketLimits(eventId, tx);
    await recordChange(tx, actor, {
      action: "event.ticket_limits_update",
      entity: { type: "event", id: eventId, label: parent.slug },
      before: { limits: readable(before) },
      after: { limits: readable(after) },
    });
    return after;
  });
}

/** Copies them to an event that got the same ticket types (copyTicketTypes keeps their `sort_order`). */
export async function copyTicketLimits(tx: Tx, fromEventId: string, toEventId: string): Promise<void> {
  const limits = await listTicketLimits(fromEventId, tx);
  if (limits.length === 0) return;
  const types = await tx
    .select({ id: ticketType.id, eventId: ticketType.eventId, sortOrder: ticketType.sortOrder })
    .from(ticketType)
    .where(inArray(ticketType.eventId, [fromEventId, toEventId]));
  const copyOf = (id: string) => {
    const { sortOrder } = types.find((t) => t.id === id)!;
    return types.find((t) => t.eventId === toEventId && t.sortOrder === sortOrder)!.id;
  };
  for (const l of limits) {
    const [row] = await tx.insert(ticketLimit).values({ eventId: toEventId, maxPerPerformance: l.maxPerPerformance }).returning();
    await tx.insert(ticketLimitType).values(l.ticketTypeIds.map((id) => ({ limitId: row!.id, ticketTypeId: copyOf(id) })));
  }
}
