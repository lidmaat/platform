import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { priceInZone } from "@/core/events";
import { LOCALES, type Locale } from "@/core/locale";
import { orderNumber } from "@/core/orders";
import { resolveText, type LocalizedText } from "@/core/text";
import { db, one, type Tx } from "@/db";
import { order, orderLine, organization, performance, sequenceCounter, seat, ticketType } from "@/db/schema";
import { PERFORMANCE_LOCK } from "@/modules/events/locks";
import { seal } from "@/server/seal";
import { ticketsOfTypeAtPerformance, sellablePerformance } from "./holds";
import { openCart } from "./cart";
import { confirmOrder } from "./confirm";
import { ORDER_TOKEN_PURPOSE } from "./shared";

// Checking out (design doc 05 §3, step 5–6): the basket becomes an order. In one transaction on the
// locked basket: the buyer picks a ticket type per seat, the prices are worked out again, the
// buyer's details and the order number go on, and the order waits for payment — or, when there is
// nothing to pay, is confirmed on the spot: tickets made, seats sold. The basket's timer runs on.

export type CheckoutInput = {
  /** The basket's secret; it stays the order's secret (the page `/t/<token>`). */
  token: string;
  buyer: { firstName: string; lastName: string; email: string; phone: string | null };
  /** The language of the buyer's pages and mails. */
  locale: Locale;
  /** The ticket type per seat; a seat not named keeps the one it has. */
  choices: readonly { performanceId: string; seatKey: string; ticketTypeId: string }[];
  /** The total the buyer saw. When today's prices add up to something else: `price_changed`, nothing placed. */
  expectedTotalCents?: number;
};

export type PlacedOrder = {
  number: string;
  status: "pending_payment" | "confirmed";
  totalCents: number;
  expiresAt: Date;
};

/** "Peter Pan — Volwassene" in every language either name has: a snapshot, a later rename does not touch it. */
export function describe(title: LocalizedText, name: LocalizedText, fallback: Locale): LocalizedText {
  const result: LocalizedText = {};
  for (const l of LOCALES) {
    if (title[l]?.trim() || name[l]?.trim()) result[l] = `${resolveText(title, l, fallback)} — ${resolveText(name, l, fallback)}`;
  }
  return result;
}

export async function checkout(input: CheckoutInput, now = new Date()): Promise<PlacedOrder> {
  return db().transaction(async (tx) => {
    const cart = await openCart(tx, input.token, now);
    if (!cart) throw new DomainError("cart_not_found");

    const lines = await tx
      .select({
        line: orderLine,
        seatKey: seat.seatKey,
        zoneKey: seat.zoneKey,
        eventId: performance.eventId,
      })
      .from(orderLine)
      .innerJoin(performance, eq(performance.id, orderLine.performanceId))
      .leftJoin(seat, eq(seat.id, orderLine.seatId))
      .where(and(eq(orderLine.orderId, cart.id), eq(orderLine.kind, "ticket")))
      .orderBy(asc(orderLine.createdAt), asc(orderLine.id));
    if (lines.length === 0) throw new DomainError("cart_empty");

    // Still for sale: a performance may have closed while the buyer filled in the form.
    const performanceIds = [...new Set(lines.map((l) => l.line.performanceId!))].sort();
    let found: Awaited<ReturnType<typeof sellablePerformance>> | undefined;
    // Every one is checked; they are all of the same event.
    for (const id of performanceIds) {
      const checked = await sellablePerformance(tx, id, now);
      found ??= checked;
    }
    const theEvent = found!.event;
    const [org] = await tx.select().from(organization).limit(1);
    const fallback = org?.defaultLocale ?? "nl";
    const timeZone = org?.timezone ?? "Europe/Brussels";

    const types = new Map((await tx.select().from(ticketType).where(eq(ticketType.eventId, theEvent.id))).map((t) => [t.id, t]));

    // The choices must be about seats in this basket.
    const chosen = new Map<string, string>();
    for (const c of input.choices) {
      const mine = lines.some((l) => l.line.performanceId === c.performanceId && l.seatKey === c.seatKey);
      if (!mine) throw new DomainError("seat_not_found", [{ path: c.seatKey, message: "not_in_basket" }]);
      chosen.set(`${c.performanceId}/${c.seatKey}`, c.ticketTypeId);
    }

    // Every line with its ticket type and today's price.
    const priced = lines.map((l) => {
      const typeId = (l.seatKey && chosen.get(`${l.line.performanceId}/${l.seatKey}`)) || l.line.ticketTypeId;
      const type = typeId ? types.get(typeId) : undefined;
      const price = type && type.visibility === "public" ? priceInZone(type, l.zoneKey) : "unavailable";
      if (!type || price === "unavailable") {
        throw new DomainError("ticket_type_not_available", [{ path: l.seatKey ?? typeId ?? "", message: "not_for_sale" }]);
      }
      return { ...l, type, unit: price ?? 0 };
    });

    // A price may have changed since the buyer looked: they confirm the new total, it is never charged silently.
    const newTotal = priced.reduce((sum, p) => sum + p.unit * p.line.quantity, 0);
    if (input.expectedTotalCents !== undefined && input.expectedTotalCents !== newTotal) {
      throw new DomainError("price_changed", [{ path: "totalCents", message: String(newTotal) }]);
    }

    // Limits of a ticket type: per order (here) and per performance (over everyone's baskets and orders).
    const perType = Map.groupBy(priced, (p) => p.type.id);
    for (const [typeId, group] of perType) {
      const type = types.get(typeId)!;
      const count = group.reduce((sum, p) => sum + p.line.quantity, 0);
      if (type.minPerOrder !== null && count < type.minPerOrder) {
        throw new DomainError("ticket_type_limit", [{ path: typeId, message: `min:${type.minPerOrder}` }]);
      }
      if (type.maxPerOrder !== null && count > type.maxPerOrder) {
        throw new DomainError("ticket_type_limit", [{ path: typeId, message: `max:${type.maxPerOrder}` }]);
      }
    }
    const capped = [...perType].filter(([typeId]) => types.get(typeId)!.maxPerPerformance !== null);
    // Cancelling a performance waits for this order, or this order sees the cancel. With a cap, everyone counting tickets
    // of the performance waits here too (like `setPlaces`).
    const locked = await tx
      .select({ status: performance.status })
      .from(performance)
      .where(inArray(performance.id, performanceIds))
      .orderBy(asc(performance.id))
      .for(capped.length > 0 ? PERFORMANCE_LOCK : "share");
    if (locked.some((p) => p.status === "cancelled")) throw new DomainError("performance_not_on_sale");
    if (capped.length > 0) {
      for (const [typeId, group] of capped) {
        const max = types.get(typeId)!.maxPerPerformance!;
        for (const id of new Set(group.map((p) => p.line.performanceId!))) {
          const mine = group.filter((p) => p.line.performanceId === id).reduce((sum, p) => sum + p.line.quantity, 0);
          const others = await ticketsOfTypeAtPerformance(tx, id, typeId, now, cart.id);
          if (others + mine > max) {
            throw new DomainError("ticket_type_limit", [{ path: typeId, message: `max:${Math.max(0, max - others)}` }]);
          }
        }
      }
    }

    // The lines, with their snapshots.
    const vatRate = org?.vatLiable ? String(org.settings.defaultVatRate ?? 6) : null;
    let total = 0;
    for (const p of priced) {
      const lineTotal = p.unit * p.line.quantity;
      total += lineTotal;
      await tx
        .update(orderLine)
        .set({
          ticketTypeId: p.type.id,
          unitPriceCents: p.unit,
          totalCents: lineTotal,
          vatRate,
          description: describe(theEvent.title, p.type.name, fallback),
        })
        .where(eq(orderLine.id, p.line.id));
    }

    const number = await nextOrderNumber(tx, now, timeZone);

    const free = total === 0;
    const placed = one(
      await tx
        .update(order)
        .set({
          number,
          status: "pending_payment",
          buyerFirstName: input.buyer.firstName,
          buyerLastName: input.buyer.lastName,
          buyerEmail: input.buyer.email,
          buyerPhone: input.buyer.phone,
          locale: input.locale,
          subtotalCents: total,
          totalCents: total,
          termsAcceptedAt: now,
          accessTokenSealed: seal(input.token, ORDER_TOKEN_PURPOSE),
        })
        .where(eq(order.id, cart.id))
        .returning(),
    );

    // Nothing to pay: confirmed on the spot (the same step a payment takes later).
    if (free) await confirmOrder(tx, placed.id, now);
    return { number: placed.number!, status: free ? "confirmed" : "pending_payment", totalCents: total, expiresAt: placed.expiresAt! };
  });
}

/** The next order number: running per year (in the organization's time zone); a transaction that rolls back makes no gap. */
export async function nextOrderNumber(tx: Tx, now: Date, timeZone: string): Promise<string> {
  const year = Number(new Intl.DateTimeFormat("en", { year: "numeric", timeZone }).format(now));
  const counter = one(
    await tx
      .insert(sequenceCounter)
      .values({ name: `order-${year}`, value: 1 })
      .onConflictDoUpdate({ target: sequenceCounter.name, set: { value: sql`${sequenceCounter.value} + 1` } })
      .returning(),
  );
  return orderNumber(year, counter.value);
}
