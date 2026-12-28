import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { priceInZone, soldOn, soldUntil } from "@/core/events";
import { splitCents } from "@/core/money";
import { ticketLimit } from "@/core/orders";
import { db, type Tx } from "@/db";
import { order, orderLine, performance, ticketType } from "@/db/schema";
import { announcePlaces } from "@/modules/events/live-seats";
import { PERFORMANCE_LOCK } from "@/modules/events/locks";
import { atCurrentPrice, type TicketType, ticketTypesForSale } from "@/modules/events/ticket-types";
import { getRegional } from "@/modules/organization";
import { type Cart, endOfferTime, openCart, recalculate, refuseOtherEvent, restartIfEmpty, startCart, ticketsInCart, toCart } from "./cart";
import { sellablePerformance } from "./holds";
import { overLimit } from "./limits";
import { anyKept, placesLeft } from "./places";

// Flex passes: the buyer chooses so many of the dates, for one price. In the basket and the order it is a line per date with
// its share of the price; the lines (and later the tickets) of one pass have the same `family_id`, and go together.

/** The dates chosen for a flex pass, in the order their rows are locked: as many as it is for, each one once, all of them its own. */
export function flexChoice(type: Pick<TicketType, "flexDates" | "dates">, performanceIds: readonly string[]): string[] {
  const ids = [...new Set(performanceIds)].sort();
  if (ids.length !== performanceIds.length || ids.length !== type.flexDates || !ids.every((id) => soldOn(type, id)))
    throw new DomainError("flex_choice_invalid");
  return ids;
}

export async function addFlexPass(
  input: { token: string | null; ticketTypeId: string; performanceIds: readonly string[] },
  now = new Date(),
): Promise<Cart> {
  return db().transaction(async (tx) => {
    const [owner] = await tx.select({ eventId: ticketType.eventId }).from(ticketType).where(eq(ticketType.id, input.ticketTypeId));
    if (!owner?.eventId) throw new DomainError("ticket_type_not_found");
    const [type] = await atCurrentPrice(
      tx,
      (await ticketTypesForSale(tx, owner.eventId, [input.ticketTypeId])).filter(
        (t) => t.id === input.ticketTypeId && t.visibility === "public" && t.flexDates !== null,
      ),
      now,
    );
    if (!type) throw new DomainError("ticket_type_not_found");
    const ids = flexChoice(type, input.performanceIds);
    const { timezone } = await getRegional(tx);
    let event: Awaited<ReturnType<typeof sellablePerformance>>["event"] | undefined;
    for (const id of ids) {
      const found = await sellablePerformance(tx, id, now);
      if (found.event.id !== owner.eventId) throw new DomainError("flex_choice_invalid");
      if (soldUntil(type, found.performance, timezone) <= now) throw new DomainError("performance_not_on_sale");
      event = found.event;
    }

    // The basket before the performances, as everywhere.
    let cart: typeof order.$inferSelect | null = await openCart(tx, input.token, now);
    const locked = await tx
      .select()
      .from(performance)
      .where(inArray(performance.id, ids))
      .orderBy(asc(performance.id))
      .for(PERFORMANCE_LOCK);
    if (locked.some((p) => p.seatingPlanId !== null)) throw new DomainError("places_not_for_sale");
    let token: string | undefined;
    if (!cart) ({ cart, token } = await startCart(tx, now));
    else {
      cart = await endOfferTime(tx, await restartIfEmpty(tx, cart, now), now);
      await refuseOtherEvent(tx, cart.id, owner.eventId);
    }

    const own = await tx
      .select({ id: orderLine.id })
      .from(orderLine)
      .where(and(eq(orderLine.orderId, cart.id), eq(orderLine.ticketTypeId, type.id)));
    if (type.maxPerOrder !== null && own.length / type.flexDates! + 1 > type.maxPerOrder) throw new DomainError("cart_full");
    if ((await ticketsInCart(tx, cart.id)) + 1 > ticketLimit(event!.maxTicketsPerOrder)) throw new DomainError("cart_full");
    await refuseFull(tx, locked, now);
    if (await overLimit(tx, owner.eventId, [{ type, dates: ids, places: 1 }], now)) throw full(ids);

    const price = priceInZone(type, null);
    if (price === "unavailable") throw new DomainError("places_not_for_sale");
    const shares = splitCents(price ?? 0, ids.length);
    const familyId = randomUUID();
    await tx.insert(orderLine).values(
      ids.map((performanceId, i) => ({
        orderId: cart.id,
        performanceId,
        ticketTypeId: type.id,
        familyId,
        quantity: 1,
        unitPriceCents: shares[i]!,
        totalCents: shares[i]!,
      })),
    );
    await recalculate(tx, cart.id);
    for (const id of ids) await announcePlaces(tx, id, now);
    const [fresh] = await tx.select().from(order).where(eq(order.id, cart.id));
    return toCart(tx, fresh!, token, now);
  });
}

/** `errors[].path` is the date that is full. */
const full = (ids: readonly string[]) =>
  new DomainError(
    "places_not_available",
    ids.map((path) => ({ path, message: "0" })),
  );

async function refuseFull(tx: Tx, performances: readonly (typeof performance.$inferSelect)[], now: Date) {
  const without: string[] = [];
  for (const p of performances) if ((await placesLeft(tx, [p], now)) < 1 || (await anyKept(tx, [p.id], now))) without.push(p.id);
  if (without.length > 0) throw full(without);
}

/** Takes a flex pass out of the basket; the places on its dates are free again. */
export async function removeFlexPass(token: string, flexId: string, now = new Date()): Promise<Cart> {
  return db().transaction(async (tx) => {
    const cart = await openCart(tx, token, now);
    if (!cart) throw new DomainError("cart_not_found");
    const gone = await tx
      .delete(orderLine)
      .where(and(eq(orderLine.orderId, cart.id), eq(orderLine.familyId, flexId)))
      .returning({ performanceId: orderLine.performanceId });
    await recalculate(tx, cart.id);
    for (const id of gone.map((l) => l.performanceId!).sort()) await announcePlaces(tx, id, now);
    const [fresh] = await tx.select().from(order).where(eq(order.id, cart.id));
    return toCart(tx, fresh!, undefined, now);
  });
}
