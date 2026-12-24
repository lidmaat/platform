import { and, asc, count, desc, eq, exists, gte, inArray, isNotNull, notExists, or, sql } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { type DiscountRule } from "@/core/discounts";
import { DomainError } from "@/core/errors";
import { type LocalizedText, resolveText } from "@/core/text";
import { db, lockRow, one, type Reader, type Tx, withPgErrors } from "@/db";
import { discount, discountTarget, event, order, orderDiscount, performance, subscription, ticketType } from "@/db/schema";
import { recordChange } from "@/modules/audit";

// Discounts ("kortingen", page /dashboard/tickets/discounts): making and changing them. What one does to an order is worked out
// in src/modules/orders/discounts.ts; placed orders keep what they got (`order_discount`), whatever happens here.

/** What a discount is limited to; not used with `allTickets`. */
export type DiscountTargets = { eventIds: string[]; subscriptionIds: string[]; ticketTypeIds: string[] };

export type DiscountInput = Omit<DiscountRule, "id" | "targetIds"> & {
  name: LocalizedText;
  /** As `normalizeCode` gives it; null = counts by itself. */
  code: string | null;
  active: boolean;
  targets: DiscountTargets;
};

export type Discount = DiscountInput & {
  id: string;
  /** Orders placed with it, that still stand. */
  uses: number;
};

type Row = typeof discount.$inferSelect;

const COLUMNS = [
  "name",
  "code",
  "active",
  "kind",
  "value",
  "combinable",
  "allTickets",
  "minTickets",
  "minDates",
  "maxTicketsPerOrder",
  "maxUses",
  "validFrom",
  "validUntil",
] as const;
const columnsOf = (row: Pick<Row, (typeof COLUMNS)[number]>) =>
  Object.fromEntries(COLUMNS.map((c) => [c, row[c]])) as Pick<Row, (typeof COLUMNS)[number]>;

/** How many orders have each of these discounts: placed ones, that did not run out and were not cancelled. */
export async function discountUses(q: Reader, ids: readonly string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await q
    .select({ id: orderDiscount.discountId, n: count() })
    .from(orderDiscount)
    .innerJoin(order, eq(order.id, orderDiscount.orderId))
    .where(and(inArray(orderDiscount.discountId, [...ids]), inArray(order.status, ["pending_payment", "confirmed"])))
    .groupBy(orderDiscount.discountId);
  return new Map(rows.map((r) => [r.id!, r.n]));
}

export async function targetsOf(q: Reader, ids: readonly string[]): Promise<Map<string, DiscountTargets>> {
  if (ids.length === 0) return new Map();
  const rows = await q
    .select()
    .from(discountTarget)
    .where(inArray(discountTarget.discountId, [...ids]))
    .orderBy(asc(discountTarget.id));
  return new Map(
    [...Map.groupBy(rows, (r) => r.discountId)].map(([id, own]) => [
      id,
      {
        eventIds: own.flatMap((t) => t.eventId ?? []),
        subscriptionIds: own.flatMap((t) => t.subscriptionId ?? []),
        ticketTypeIds: own.flatMap((t) => t.ticketTypeId ?? []),
      },
    ]),
  );
}

const NO_TARGETS: DiscountTargets = { eventIds: [], subscriptionIds: [], ticketTypeIds: [] };

async function details(q: Reader, rows: readonly Row[]): Promise<Discount[]> {
  const ids = rows.map((r) => r.id);
  const targets = await targetsOf(q, ids);
  const uses = await discountUses(q, ids);
  return rows.map((r) => ({ id: r.id, ...columnsOf(r), targets: targets.get(r.id) ?? NO_TARGETS, uses: uses.get(r.id) ?? 0 }));
}

/** Newest first. */
export async function listDiscounts(): Promise<Discount[]> {
  return details(db(), await db().select().from(discount).orderBy(desc(discount.createdAt), desc(discount.id)));
}

export async function getDiscount(id: string): Promise<Discount | null> {
  const [found] = await details(db(), await db().select().from(discount).where(eq(discount.id, id)));
  return found ?? null;
}

const write = <T>(fn: () => Promise<T>) => withPgErrors(fn, { unique: "discount_code_taken", foreignKey: "discount_target_not_found" });

/** For the audit trail: names instead of ids, and the value by what it is. */
async function auditable(tx: Tx, { kind, value, ...row }: Row) {
  const targets = await tx
    .select({ name: sql<LocalizedText>`coalesce(${event.title}, ${subscription.name}, ${ticketType.name})` })
    .from(discountTarget)
    .leftJoin(event, eq(event.id, discountTarget.eventId))
    .leftJoin(subscription, eq(subscription.id, discountTarget.subscriptionId))
    .leftJoin(ticketType, eq(ticketType.id, discountTarget.ticketTypeId))
    .where(eq(discountTarget.discountId, row.id))
    .orderBy(asc(discountTarget.id));
  return {
    name: row.name,
    code: row.code,
    active: row.active,
    percentage: kind === "percentage" ? value : null,
    amountPerTicketCents: kind === "amount" ? value : null,
    combinable: row.combinable,
    onlyFor: row.allTickets ? null : targets.map((t) => resolveText(t.name, "nl", "nl")),
    minTickets: row.minTickets,
    minDates: row.minDates,
    maxTicketsPerOrder: row.maxTicketsPerOrder,
    maxUses: row.maxUses,
    validFrom: row.validFrom,
    validUntil: row.validUntil,
  };
}

const label = (row: Row) => resolveText(row.name, "nl", "nl");

async function saveTargets(tx: Tx, discountId: string, input: DiscountInput) {
  await tx.delete(discountTarget).where(eq(discountTarget.discountId, discountId));
  if (input.allTickets) return;
  const { eventIds, subscriptionIds, ticketTypeIds } = input.targets;
  const values = [
    ...new Set(eventIds).values().map((eventId) => ({ discountId, eventId })),
    ...new Set(subscriptionIds).values().map((subscriptionId) => ({ discountId, subscriptionId })),
    ...new Set(ticketTypeIds).values().map((ticketTypeId) => ({ discountId, ticketTypeId })),
  ];
  if (values.length === 0) throw new DomainError("invalid_request", [{ path: "targets", message: "required" }]);
  await tx.insert(discountTarget).values(values);
}

export async function createDiscount(input: DiscountInput, actor: Actor): Promise<Discount> {
  return write(() =>
    db().transaction(async (tx) => {
      const row = one(await tx.insert(discount).values(columnsOf(input)).returning());
      await saveTargets(tx, row.id, input);
      const [created] = await details(tx, [row]);
      await recordChange(tx, actor, {
        action: "discount.create",
        entity: { type: "discount", id: row.id, label: label(row) },
        after: await auditable(tx, row),
      });
      return created!;
    }),
  );
}

export async function updateDiscount(id: string, input: DiscountInput, actor: Actor): Promise<Discount> {
  return write(() =>
    db().transaction(async (tx) => {
      const current = await lockRow(tx, discount, id, "discount_not_found");
      const before = await auditable(tx, current);
      const row = one(
        await tx
          .update(discount)
          .set({ ...columnsOf(input), updatedAt: new Date() })
          .where(eq(discount.id, id))
          .returning(),
      );
      await saveTargets(tx, id, input);
      const [updated] = await details(tx, [row]);
      await recordChange(tx, actor, {
        action: "discount.update",
        entity: { type: "discount", id, label: label(row) },
        before,
        after: await auditable(tx, row),
      });
      return updated!;
    }),
  );
}

export async function deleteDiscount(id: string, actor: Actor): Promise<void> {
  await db().transaction(async (tx) => {
    const current = await lockRow(tx, discount, id, "discount_not_found");
    const before = await auditable(tx, current);
    await tx.delete(discount).where(eq(discount.id, id));
    await recordChange(tx, actor, {
      action: "discount.delete",
      entity: { type: "discount", id, label: label(current) },
      before,
    });
  });
}

/** An event or subscription a discount can be limited to, with its ticket types. */
export type DiscountChoice = {
  kind: "event" | "subscription";
  id: string;
  name: LocalizedText;
  types: { id: string; name: LocalizedText }[];
};

/** What a discount can be for: what is not over yet, and what `chosen` already names. */
export async function discountChoices(chosen: DiscountTargets = NO_TARGETS, now = new Date()): Promise<DiscountChoice[]> {
  const typesChosen = chosen.ticketTypeIds.length ? inArray(ticketType.id, chosen.ticketTypeIds) : sql`false`;
  const dates = db()
    .select({ one: sql`1` })
    .from(performance);
  const events = await db()
    .select({ id: event.id, name: event.title })
    .from(event)
    .where(
      or(
        notExists(dates.where(eq(performance.eventId, event.id))),
        exists(
          db()
            .select({ one: sql`1` })
            .from(performance)
            .where(and(eq(performance.eventId, event.id), gte(performance.startsAt, now))),
        ),
        chosen.eventIds.length ? inArray(event.id, chosen.eventIds) : undefined,
        inArray(
          event.id,
          db()
            .select({ id: ticketType.eventId })
            .from(ticketType)
            .where(and(isNotNull(ticketType.eventId), typesChosen)),
        ),
      ),
    )
    .orderBy(desc(event.createdAt));
  const subscriptions = await db()
    .select({ id: subscription.id, name: subscription.name })
    .from(subscription)
    .orderBy(desc(subscription.createdAt));
  const owners = [...events, ...subscriptions].map((o) => o.id);
  const types = owners.length
    ? await db()
        .select({ id: ticketType.id, name: ticketType.name, eventId: ticketType.eventId, subscriptionId: ticketType.subscriptionId })
        .from(ticketType)
        .where(or(inArray(ticketType.eventId, owners), inArray(ticketType.subscriptionId, owners)))
        .orderBy(asc(ticketType.sortOrder), asc(ticketType.id))
    : [];
  const typesOf = (id: string) => types.filter((t) => (t.eventId ?? t.subscriptionId) === id).map(({ id, name }) => ({ id, name }));
  return [
    ...subscriptions.map((s) => ({ kind: "subscription" as const, ...s, types: typesOf(s.id) })),
    ...events.map((e) => ({ kind: "event" as const, ...e, types: typesOf(e.id) })),
  ];
}
