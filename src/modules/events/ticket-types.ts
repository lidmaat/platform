import { DomainError } from "@/core/errors";
import { and, asc, eq, inArray, max, sql } from "drizzle-orm";
import { recordAudit, recordChange } from "@/modules/audit";
import type { Actor } from "@/core/audit";
import { type LocalizedText } from "@/core/text";
import {
  atPriceNow,
  type AtPriceNow,
  type EarlyPrice,
  earlyPriceOn,
  type PassSale,
  type PassScan,
  placesPerTicket,
  type TicketPricing,
  type TicketTypeDate,
  ticketTypeProblem,
  type TicketVisibility,
  type ZonePrices,
} from "@/core/events";
import { db, type Reader, type Tx, one } from "@/db";
import { ticketType, ticketTypePerformance, orderLine, performance } from "@/db/schema";
import { hasOrderLines, ticketsSold } from "./places";
import { lockEvent, lockTicketType } from "./locks";

// Ticket types of an event ("tarieven", design doc 03 §ticket_type). Rules in src/core/events/ticket-type.ts.

export type TicketType = {
  id: string;
  name: LocalizedText;
  description: LocalizedText;
  pricing: TicketPricing;
  priceCents: number | null;
  /** Per seating zone: another price, or null = not for sale there (src/core/events/ticket-type.ts). */
  zonePrices: ZonePrices;
  visibility: TicketVisibility;
  minPerOrder: number | null;
  maxPerOrder: number | null;
  maxPerPerformance: number | null;
  requiresAttendeeName: boolean;
  buyerCanRename: boolean;
  /** The dates it is sold on, by date; null = all of them. */
  dates: TicketTypeDate[] | null;
  /** Set = a pass: one ticket for all its dates. */
  passScan: PassScan | null;
  passSaleUntil: PassSale;
  reentry: boolean;
  /** A family ticket: the price is for this many people. */
  persons: number;
  /** With passScan `visits`: a card for this many. */
  visits: number | null;
  /** A flex pass: the buyer chooses this many of its dates. */
  flexDates: number | null;
} & EarlyPrice;

type Optional =
  | keyof EarlyPrice
  | "persons"
  | "visits"
  | "flexDates"
  | "zonePrices"
  | "buyerCanRename"
  | "dates"
  | "passScan"
  | "passSaleUntil"
  | "reentry";

export type TicketTypeInput = Omit<TicketType, "id" | Optional> & Partial<Pick<TicketType, Optional>>;

type Row = typeof ticketType.$inferSelect;

const toTicketType = (r: Row, dates: TicketTypeDate[]): TicketType => ({
  id: r.id,
  name: r.name,
  description: r.description,
  pricing: r.pricing,
  priceCents: r.priceCents,
  zonePrices: r.zonePrices,
  visibility: r.visibility,
  minPerOrder: r.minPerOrder,
  maxPerOrder: r.maxPerOrder,
  maxPerPerformance: r.maxPerPerformance,
  requiresAttendeeName: r.requiresAttendeeName,
  buyerCanRename: r.buyerCanRename,
  dates: r.allDates ? null : dates,
  passScan: r.passScan,
  passSaleUntil: r.passSaleUntil,
  reentry: r.reentry,
  persons: r.persons,
  visits: r.visits,
  flexDates: r.flexDates,
  earlyPriceCents: r.earlyPriceCents,
  earlyZonePrices: r.earlyZonePrices,
  earlyUntil: r.earlyUntil,
  earlyQuantity: r.earlyQuantity,
});

/** The rows with their dates; most ticket types are sold on all dates, and then nothing more is read. */
async function withDates(q: Reader, rows: Row[]): Promise<TicketType[]> {
  const ids = rows.filter((r) => !r.allDates).map((r) => r.id);
  const { ticketTypeId, performanceId, entryFrom, entryUntil } = ticketTypePerformance;
  const links = ids.length
    ? await q
        .select({ ticketTypeId, date: { performanceId, entryFrom, entryUntil } })
        .from(ticketTypePerformance)
        .innerJoin(performance, eq(performance.id, performanceId))
        .where(inArray(ticketTypeId, ids))
        .orderBy(asc(performance.startsAt), asc(performance.id))
    : [];
  return rows.map((r) =>
    toTicketType(
      r,
      links.filter((l) => l.ticketTypeId === r.id).map((l) => l.date),
    ),
  );
}

/** What is stored in the ticket type's own row. */
function columnsOf({ dates, ...fields }: TicketTypeInput) {
  return { ...fields, allDates: dates == null };
}

/** Replaces the dates. The caller holds the event's lock (and with it nothing of the ticket type is being ordered). */
async function saveDates(
  tx: Tx,
  id: string,
  eventId: string,
  beforeType: Pick<TicketType, "dates" | "passScan"> | null,
  { dates: after = null, passScan = null, flexDates = null }: Partial<Pick<TicketType, "dates" | "passScan" | "flexDates">>,
) {
  const before = beforeType?.dates ?? null;
  const wanted = new Set(after?.map((d) => d.performanceId));
  if (after) {
    const own = await tx
      .select({ id: performance.id, planId: performance.seatingPlanId })
      .from(performance)
      .where(eq(performance.eventId, eventId));
    if (wanted.size !== after.length || !after.every((d) => own.some((p) => p.id === d.performanceId)))
      throw new DomainError("ticket_type_dates_invalid");
    if ((passScan || flexDates) && own.some((p) => p.planId !== null && wanted.has(p.id)))
      throw new DomainError(passScan ? "pass_dates_invalid" : "flex_dates_invalid");
  }
  // A sold date stays: the tickets out there would lose their entry times.
  const removed = (before ?? []).map((d) => d.performanceId).filter((p) => !wanted.has(p));
  // A card for visits takes no places: it may get more dates.
  const grown = passScan === "visits" && beforeType?.passScan === "visits" && removed.length === 0;
  // Whoever bought a pass bought these dates, and each of them counted its place.
  if (!grown && beforeType && (passScan || beforeType.passScan)) {
    const same = !!passScan === !!beforeType.passScan && removed.length === 0 && wanted.size === before?.length;
    if (!same && (await hasOrderLines(tx, eq(orderLine.ticketTypeId, id)))) throw new DomainError("pass_sold");
  } else if (removed.length && (await hasOrderLines(tx, and(eq(orderLine.ticketTypeId, id), inArray(orderLine.performanceId, removed))!)))
    throw new DomainError("ticket_type_date_sold");
  await tx.delete(ticketTypePerformance).where(eq(ticketTypePerformance.ticketTypeId, id));
  if (after?.length) await tx.insert(ticketTypePerformance).values(after.map((d) => ({ ...d, ticketTypeId: id })));
}

/** Everything but the id: what is stored, compared and recorded. */
function fieldsOf(t: TicketType): TicketTypeInput {
  const copy: Partial<TicketType> = { ...t };
  delete copy.id;
  return copy as TicketTypeInput;
}

function check(input: TicketTypeInput) {
  const problem = ticketTypeProblem(input);
  if (problem) throw new DomainError(problem);
}

/** In the order buyers see them. */
export async function listTicketTypes(eventId: string, q: Reader = db()): Promise<TicketType[]> {
  const rows = await q
    .select()
    .from(ticketType)
    .where(eq(ticketType.eventId, eventId))
    .orderBy(asc(ticketType.sortOrder), asc(ticketType.createdAt));
  return withDates(q, rows);
}

/** The rates of a subscription, in order: the price is for one seat on all its dates. */
export async function subscriptionRates(subscriptionId: string, q: Reader = db()): Promise<TicketType[]> {
  const rows = await q
    .select()
    .from(ticketType)
    .where(eq(ticketType.subscriptionId, subscriptionId))
    .orderBy(asc(ticketType.sortOrder), asc(ticketType.createdAt));
  return withDates(q, rows);
}

/**
 * The event's ticket types, to sell those with these ids: staff changing one of them (its dates, say) wait until this is
 * done and then see the order, or what they changed is seen here.
 */
export async function ticketTypesForSale(tx: Tx, eventId: string, ids: readonly string[]): Promise<TicketType[]> {
  await tx
    .select({ id: ticketType.id })
    .from(ticketType)
    .where(inArray(ticketType.id, [...ids]))
    .orderBy(asc(ticketType.id))
    .for("key share");
  return listTicketTypes(eventId, tx);
}

/**
 * These ticket types at the price of now, their early price while it lasts. `placing`: an order is being made with it, so
 * whoever else orders one of the first tickets waits here (after the performances and seats, before the discounts).
 */
export async function atCurrentPrice(
  q: Reader,
  types: readonly TicketType[],
  now: Date,
  placing = false,
): Promise<AtPriceNow<TicketType>[]> {
  const counted = types.filter((t) => t.earlyQuantity !== null && earlyPriceOn(t, 0, now)).map((t) => t.id);
  if (placing && counted.length)
    await q
      .select({ id: ticketType.id })
      .from(ticketType)
      .where(inArray(ticketType.id, counted))
      .orderBy(asc(ticketType.id))
      .for("no key update");
  const sold = await ticketsSold(q, counted);
  return types.map((t) => atPriceNow(t, (sold.get(t.id) ?? 0) / placesPerTicket(t), now));
}

/** The ticket types of several events at once, by event id (each list in order). */
export async function ticketTypesByEvent(eventIds: readonly string[], q: Reader = db()): Promise<Map<string, TicketType[]>> {
  const result = new Map<string, TicketType[]>(eventIds.map((id) => [id, []]));
  if (eventIds.length === 0) return result;
  const rows = await q
    .select()
    .from(ticketType)
    .where(inArray(ticketType.eventId, [...eventIds]))
    .orderBy(asc(ticketType.sortOrder), asc(ticketType.createdAt));
  for (const [i, t] of (await withDates(q, rows)).entries()) result.get(rows[i]!.eventId!)?.push(t);
  return result;
}

const label = (slug: string, name: LocalizedText) => `${slug}: ${Object.values(name).find(Boolean) ?? "?"}`;

/** Added at the end of the list. */
export async function createTicketType(eventId: string, input: TicketTypeInput, actor: Actor): Promise<TicketType> {
  check(input);
  return db().transaction(async (tx) => {
    const parent = await lockEvent(tx, eventId);
    const { last } = one(
      await tx
        .select({ last: max(ticketType.sortOrder) })
        .from(ticketType)
        .where(eq(ticketType.eventId, eventId)),
    );
    const row = one(
      await tx
        .insert(ticketType)
        .values({ ...columnsOf(input), eventId, sortOrder: (last ?? -1) + 1 })
        .returning(),
    );
    if (input.dates) await saveDates(tx, row.id, eventId, null, input);
    const created = one(await withDates(tx, [row]));
    await recordChange(tx, actor, {
      action: "event.ticket_type_create",
      entity: { type: "ticket_type", id: row.id, label: label(parent.slug, row.name) },
      after: fieldsOf(created),
    });
    return created;
  });
}

/** Changes the given fields; the result must still follow the rules. */
export async function updateTicketType(id: string, patch: Partial<TicketTypeInput>, actor: Actor): Promise<TicketType> {
  return db().transaction(async (tx) => {
    const {
      ticketType: current,
      event: { slug },
    } = await lockTicketType(tx, id);
    const before = one(await withDates(tx, [current]));
    const next = { ...before, ...patch };
    // Switching to free drops the price, also per zone ("not for sale" stays).
    if (next.pricing === "free") {
      next.priceCents = null;
      Object.assign(next, { earlyPriceCents: null, earlyZonePrices: {}, earlyUntil: null, earlyQuantity: null });
    }
    if (next.pricing === "free" && before.pricing !== "free") {
      next.zonePrices = Object.fromEntries(Object.entries(next.zonePrices).filter(([, price]) => price === null));
    }
    check(next);
    // The people of a sold family ticket have their places, tickets and shares of the price.
    const same = next.persons === before.persons && next.visits === before.visits && next.flexDates === before.flexDates;
    if (!same && (await hasOrderLines(tx, eq(orderLine.ticketTypeId, id)))) throw new DomainError("ticket_type_persons_sold");
    const row = one(
      await tx
        .update(ticketType)
        .set(columnsOf(fieldsOf(next)))
        .where(eq(ticketType.id, id))
        .returning(),
    );
    if (patch.dates !== undefined || patch.passScan !== undefined || patch.flexDates != null)
      await saveDates(tx, id, current.eventId!, before, next);
    const updated = one(await withDates(tx, [row]));
    await recordChange(tx, actor, {
      action: "event.ticket_type_update",
      entity: { type: "ticket_type", id: id, label: label(slug, row.name) },
      before: fieldsOf(before),
      after: fieldsOf(updated),
    });
    return updated;
  });
}

/** Only while the event is a draft; later only while nothing is sold. */
export async function deleteTicketType(id: string, actor: Actor): Promise<void> {
  await db().transaction(async (tx) => {
    const {
      ticketType: current,
      event: { slug, status },
    } = await lockTicketType(tx, id);
    if (status !== "draft") throw new DomainError("event_not_draft");
    if (await hasOrderLines(tx, eq(orderLine.ticketTypeId, id))) throw new DomainError("event_has_orders");
    await tx.delete(ticketType).where(eq(ticketType.id, id));
    await recordChange(tx, actor, {
      action: "event.ticket_type_delete",
      entity: { type: "ticket_type", id, label: label(slug, current.name) },
      before: { name: current.name },
    });
  });
}

/** Puts the event's ticket types in this order. `ids` must be exactly its ticket types. */
export async function reorderTicketTypes(eventId: string, ids: string[], actor: Actor): Promise<TicketType[]> {
  await db().transaction(async (tx) => {
    const parent = await lockEvent(tx, eventId);
    const rows = await tx.select({ id: ticketType.id }).from(ticketType).where(eq(ticketType.eventId, eventId)).for("update");
    const current = new Set(rows.map((r) => r.id));
    if (ids.length !== current.size || new Set(ids).size !== ids.length || !ids.every((i) => current.has(i))) {
      throw new DomainError("ticket_types_mismatch");
    }
    for (const [index, id] of ids.entries()) {
      await tx
        .update(ticketType)
        .set({ sortOrder: index })
        .where(and(eq(ticketType.id, id), eq(ticketType.eventId, eventId)));
    }
    await recordAudit(tx, actor, { action: "event.ticket_type_reorder", entityType: "event", entityId: eventId, entityLabel: parent.slug });
  });
  return listTicketTypes(eventId);
}

/** Copies the ticket types of one event to another (duplicating an event). Not their chosen dates and early prices: those were for that time. */
export async function copyTicketTypes(tx: Tx, fromEventId: string, toEventId: string): Promise<void> {
  await tx.execute(sql`
    insert into ${ticketType} (event_id, name, description, pricing, price_cents, zone_prices, all_dates, pass_scan, pass_sale_until, reentry, persons, visits, flex_dates, visibility, min_per_order,
      max_per_order, max_per_performance, requires_attendee_name, buyer_can_rename, sort_order)
    select ${toEventId}, name, description, pricing, price_cents, zone_prices, all_dates, pass_scan, pass_sale_until, reentry, persons, visits, flex_dates, visibility, min_per_order,
      max_per_order, max_per_performance, requires_attendee_name, buyer_can_rename, sort_order
    from ${ticketType} where event_id = ${fromEventId}`);
}
