import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import { type LocalizedText, resolveText } from "@/core/text";
import { db, lockRow, one, type Reader, type Tx } from "@/db";
import { event, extra, extraItem, order, orderLine } from "@/db/schema";
import { recordChange } from "@/modules/audit";
import { hasOrderLines } from "./places";
import { lockEvent } from "./locks";

// Extras of an event (page /dashboard/tickets/events/<slug>/extras): what is sold next to the tickets. Ordering them is in
// src/modules/orders/extras.ts.

export type ExtraInput = {
  name: LocalizedText;
  description: LocalizedText;
  priceCents: number;
  /** For the whole event; null = unlimited. */
  stock: number | null;
  maxPerOrder: number | null;
  /** Off: not sold anymore; what was bought stays valid. */
  active: boolean;
};

export type Extra = ExtraInput & {
  id: string;
  /** In orders that are paid or being paid, without the cancelled ones. */
  sold: number;
  handedOut: number;
  /** What those in confirmed orders cost. */
  revenueCents: number;
};

/** What a buyer can choose; `left` null = as many as they want. */
export type ExtraForSale = Pick<Extra, "id" | "name" | "description" | "priceCents"> & { left: number | null };

const cancelled = sql`(select count(*)::int from extra_item i where i.order_line_id = ${orderLine.id} and i.status = 'cancelled')`;

/** How many of each are in orders that stand, with what they cost. */
export async function extrasSold(q: Reader, extraIds: readonly string[]): Promise<Map<string, { sold: number; revenueCents: number }>> {
  if (extraIds.length === 0) return new Map();
  const rows = await q
    .select({
      id: orderLine.extraId,
      sold: sql<number>`sum(${orderLine.quantity} - ${cancelled})::int`,
      revenueCents: sql<number>`(coalesce(sum(${orderLine.unitPriceCents} * (${orderLine.quantity} - ${cancelled})) filter (where ${order.status} = 'confirmed'), 0))::int`,
    })
    .from(orderLine)
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(and(inArray(orderLine.extraId, [...extraIds]), inArray(order.status, ["pending_payment", "confirmed"])))
    .groupBy(orderLine.extraId);
  return new Map(rows.map(({ id, ...n }) => [id!, n]));
}

type Row = typeof extra.$inferSelect;

const fieldsOf = ({ name, description, priceCents, stock, maxPerOrder, active }: Row): ExtraInput => ({
  name,
  description,
  priceCents,
  stock,
  maxPerOrder,
  active,
});

/** Oldest first, as buyers see them. */
export async function listExtras(eventId: string, q: Reader = db()): Promise<Extra[]> {
  const rows = await q.select().from(extra).where(eq(extra.eventId, eventId)).orderBy(asc(extra.id));
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return [];
  const sold = await extrasSold(q, ids);
  const out = await q
    .select({ id: orderLine.extraId, n: sql<number>`count(*)::int` })
    .from(extraItem)
    .innerJoin(orderLine, eq(orderLine.id, extraItem.orderLineId))
    .where(and(inArray(orderLine.extraId, ids), eq(extraItem.status, "valid"), sql`${extraItem.handedOutAt} is not null`))
    .groupBy(orderLine.extraId);
  return rows.map((r) => ({
    id: r.id,
    ...fieldsOf(r),
    ...(sold.get(r.id) ?? { sold: 0, revenueCents: 0 }),
    handedOut: out.find((o) => o.id === r.id)?.n ?? 0,
  }));
}

export async function extrasForSale(eventId: string): Promise<ExtraForSale[]> {
  return (await listExtras(eventId))
    .filter((e) => e.active)
    .map(({ id, name, description, priceCents, stock, maxPerOrder, sold }) => {
      const left = Math.min(maxPerOrder ?? Infinity, stock === null ? Infinity : Math.max(0, stock - sold));
      return { id, name, description, priceCents, left: Number.isFinite(left) ? left : null };
    });
}

const label = (slug: string, name: LocalizedText) => `${slug}: ${resolveText(name, "nl", "nl")}`;
const withNumbers = async (tx: Tx, row: Row) => (await listExtras(row.eventId, tx)).find((e) => e.id === row.id)!;

export async function createExtra(eventId: string, input: ExtraInput, actor: Actor): Promise<Extra> {
  return db().transaction(async (tx) => {
    const parent = await lockEvent(tx, eventId);
    const row = one(
      await tx
        .insert(extra)
        .values({ ...input, eventId })
        .returning(),
    );
    await recordChange(tx, actor, {
      action: "event.extra_create",
      entity: { type: "extra", id: row.id, label: label(parent.slug, row.name) },
      after: fieldsOf(row),
    });
    return withNumbers(tx, row);
  });
}

/** The extra, locked, with the slug of its event. */
async function lockExtra(tx: Tx, id: string) {
  const row = await lockRow(tx, extra, id, "extra_not_found");
  const [parent] = await tx.select({ slug: event.slug }).from(event).where(eq(event.id, row.eventId));
  return { row, slug: parent!.slug };
}

export async function updateExtra(id: string, patch: Partial<ExtraInput>, actor: Actor): Promise<Extra> {
  return db().transaction(async (tx) => {
    const { row: before, slug } = await lockExtra(tx, id);
    const row = one(
      await tx
        .update(extra)
        .set({ updatedAt: new Date(), ...patch })
        .where(eq(extra.id, id))
        .returning(),
    );
    await recordChange(tx, actor, {
      action: "event.extra_update",
      entity: { type: "extra", id, label: label(slug, row.name) },
      before: fieldsOf(before),
      after: fieldsOf(row),
    });
    return withNumbers(tx, row);
  });
}

/** Only one that nobody ever ordered; else it is switched off. */
export async function deleteExtra(id: string, actor: Actor): Promise<void> {
  await db().transaction(async (tx) => {
    const { row, slug } = await lockExtra(tx, id);
    if (await hasOrderLines(tx, eq(orderLine.extraId, id))) throw new DomainError("extra_has_orders");
    await tx.delete(extra).where(eq(extra.id, id));
    await recordChange(tx, actor, {
      action: "event.extra_delete",
      entity: { type: "extra", id, label: label(slug, row.name) },
      before: { name: row.name },
    });
  });
}

export async function copyExtras(tx: Tx, fromEventId: string, toEventId: string): Promise<void> {
  const rows = await tx.select().from(extra).where(eq(extra.eventId, fromEventId)).orderBy(asc(extra.id));
  if (rows.length) await tx.insert(extra).values(rows.map((r) => ({ ...fieldsOf(r), eventId: toEventId })));
}
