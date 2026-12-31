import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { type LocalizedText } from "@/core/text";
import { db, type Reader, type Tx } from "@/db";
import { event, extra, extraItem, order, orderLine, performance, user } from "@/db/schema";
import { extrasSold } from "@/modules/events/extras";
import { announceOrder, fullName, newTicketCode } from "./shared";

// Extras in an order: chosen at checkout or at the desk, next to tickets. They have no place in the basket: an order that
// waits for payment keeps its stock, and gives it back when it runs out.

export type ExtraChoice = { extraId: string; quantity: number };
export type ExtraLine = { extraId: string; name: LocalizedText; unit: number; quantity: number };

/**
 * The chosen extras of this event (null: a subscription, which has none) with their price. `placing`: an order is being made with them, so whoever else buys the
 * last ones waits here (after the places, before the discounts), and there must be enough left.
 */
export async function priceExtras(
  q: Reader,
  eventId: string | null,
  choices: readonly ExtraChoice[],
  placing = false,
): Promise<ExtraLine[]> {
  const wanted = new Map<string, number>();
  for (const c of choices) if (c.quantity > 0) wanted.set(c.extraId, (wanted.get(c.extraId) ?? 0) + c.quantity);
  if (wanted.size === 0) return [];
  if (eventId === null) throw new DomainError("extra_not_available", [{ path: "extras", message: "0" }]);
  const query = q
    .select()
    .from(extra)
    .where(and(eq(extra.eventId, eventId), eq(extra.active, true), inArray(extra.id, [...wanted.keys()])))
    .orderBy(asc(extra.id));
  const rows = placing ? await query.for("no key update") : await query;
  const sold = placing ? await extrasSold(q, [...wanted.keys()]) : new Map<string, never>();
  return [...wanted].map(([extraId, quantity]) => {
    const row = rows.find((r) => r.id === extraId);
    const left = row
      ? Math.min(row.maxPerOrder ?? Infinity, row.stock === null ? Infinity : Math.max(0, row.stock - (sold.get(extraId)?.sold ?? 0)))
      : 0;
    if (!row || (placing && quantity > left)) throw new DomainError("extra_not_available", [{ path: extraId, message: String(left) }]);
    return { extraId, name: row.name, unit: row.priceCents, quantity };
  });
}

export const extrasTotal = (lines: readonly ExtraLine[]): number => lines.reduce((sum, l) => sum + l.unit * l.quantity, 0);

export async function saveExtras(tx: Tx, orderId: string, lines: readonly ExtraLine[], vatRate: string | null): Promise<void> {
  if (lines.length === 0) return;
  await tx.insert(orderLine).values(
    lines.map((l) => ({
      orderId,
      kind: "product" as const,
      extraId: l.extraId,
      description: l.name,
      quantity: l.quantity,
      unitPriceCents: l.unit,
      totalCents: l.unit * l.quantity,
      vatRate,
    })),
  );
}

/** Makes the codes of the extras of an order that is being confirmed. */
export async function makeExtraItems(tx: Tx, orderId: string): Promise<void> {
  const lines = await tx
    .select({ id: orderLine.id, quantity: orderLine.quantity })
    .from(orderLine)
    .where(and(eq(orderLine.orderId, orderId), eq(orderLine.kind, "product")))
    .orderBy(asc(orderLine.id));
  const items = lines.flatMap((l) => Array.from({ length: l.quantity }, () => ({ orderLineId: l.id, code: newTicketCode() })));
  if (items.length > 0) await tx.insert(extraItem).values(items);
}

/** What an order has of extras: a line for each kind, with the bought ones once it is confirmed. */
export async function extrasOfOrder(q: Reader, orderId: string) {
  const lines = await q
    .select({
      id: orderLine.id,
      name: orderLine.description,
      quantity: orderLine.quantity,
      totalCents: orderLine.totalCents,
      unitPriceCents: orderLine.unitPriceCents,
    })
    .from(orderLine)
    .where(and(eq(orderLine.orderId, orderId), eq(orderLine.kind, "product")))
    .orderBy(asc(orderLine.id));
  if (lines.length === 0) return [];
  const items = await q
    .select({
      id: extraItem.id,
      lineId: extraItem.orderLineId,
      status: extraItem.status,
      code: extraItem.code,
      handedOutAt: extraItem.handedOutAt,
    })
    .from(extraItem)
    .where(
      inArray(
        extraItem.orderLineId,
        lines.map((l) => l.id),
      ),
    )
    .orderBy(asc(extraItem.id));
  return lines.map((l) => ({ ...l, items: items.flatMap(({ lineId, ...i }) => (lineId === l.id ? [i] : [])) }));
}

export type ExtraBuyer = {
  orderId: string;
  orderNumber: string;
  buyerName: string;
  extraName: LocalizedText;
  quantity: number;
  handedOut: number;
};

/** Who bought extras of this event, by name: only what still stands of confirmed orders. */
export async function extraBuyers(eventId: string): Promise<ExtraBuyer[]> {
  const rows = await db()
    .select({
      orderId: order.id,
      orderNumber: order.number,
      first: order.buyerFirstName,
      last: order.buyerLastName,
      extraName: extra.name,
      quantity: sql<number>`count(*)::int`,
      handedOut: sql<number>`count(${extraItem.handedOutAt})::int`,
    })
    .from(extraItem)
    .innerJoin(orderLine, eq(orderLine.id, extraItem.orderLineId))
    .innerJoin(extra, eq(extra.id, orderLine.extraId))
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(and(eq(extra.eventId, eventId), eq(extraItem.status, "valid"), eq(order.status, "confirmed")))
    .groupBy(order.id, extra.id)
    .orderBy(asc(order.buyerLastName), asc(order.buyerFirstName), asc(order.number), asc(extra.id));
  return rows.map(({ first, last, orderNumber, ...r }) => ({ ...r, orderNumber: orderNumber ?? "", buyerName: fullName(first, last) }));
}

export type ScannedExtra = { itemId: string; orderNumber: string; buyerName: string; name: LocalizedText };

export type ExtraScan =
  | { result: "extra_ok"; extra: ScannedExtra; handedOutAt: Date }
  | { result: "extra_duplicate"; extra: ScannedExtra; handedOut: { at: Date; by: string | null } }
  | { result: "extra_cancelled"; extra: ScannedExtra }
  | { result: "extra_other_event"; extra: ScannedExtra; eventTitle: LocalizedText };

/**
 * Hands out the extra with this code, once: null when no extra has it. The row is locked, so of two scanners one hears that
 * it was handed out already.
 */
export async function handOutExtra(tx: Tx, code: string, performanceId: string, userId: string, at: Date): Promise<ExtraScan | null> {
  const [found] = await tx
    .select({
      item: extraItem,
      name: extra.name,
      eventId: extra.eventId,
      eventTitle: event.title,
      orderId: order.id,
      orderNumber: order.number,
      first: order.buyerFirstName,
      last: order.buyerLastName,
    })
    .from(extraItem)
    .innerJoin(orderLine, eq(orderLine.id, extraItem.orderLineId))
    .innerJoin(extra, eq(extra.id, orderLine.extraId))
    .innerJoin(event, eq(event.id, extra.eventId))
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(eq(extraItem.code, code))
    .for("update", { of: extraItem });
  if (!found) return null;
  const { item } = found;
  const shown = { itemId: item.id, orderNumber: found.orderNumber ?? "", buyerName: fullName(found.first, found.last), name: found.name };
  if (item.status !== "valid") return { result: "extra_cancelled", extra: shown };
  const [chosen] = await tx.select({ eventId: performance.eventId }).from(performance).where(eq(performance.id, performanceId));
  if (chosen?.eventId !== found.eventId) return { result: "extra_other_event", extra: shown, eventTitle: found.eventTitle };
  if (item.handedOutAt) {
    const [by] = item.handedOutByUserId ? await tx.select({ name: user.name }).from(user).where(eq(user.id, item.handedOutByUserId)) : [];
    return { result: "extra_duplicate", extra: shown, handedOut: { at: item.handedOutAt, by: by?.name ?? null } };
  }
  await tx.update(extraItem).set({ handedOutAt: at, handedOutByUserId: userId }).where(eq(extraItem.id, item.id));
  // Only a confirmed order has valid extras.
  await announceOrder(tx, found.orderId, "confirmed");
  return { result: "extra_ok", extra: shown, handedOutAt: at };
}
