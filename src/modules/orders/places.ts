import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { priceInZone } from "@/core/events";
import { holdDeadline, ticketLimit } from "@/core/orders";
import { db, one } from "@/db";
import { order, orderLine, performance, ticketType } from "@/db/schema";
import { announcePlaces } from "@/modules/events/live-seats";
import { PERFORMANCE_LOCK } from "@/modules/events/locks";
import { placesTaken } from "@/modules/events/places";
import {
  openCart,
  recalculate,
  restartIfEmpty,
  sellablePerformance,
  ticketsOfTypeAtPerformance,
  seatHoldMinutes,
  ticketsInCart,
  toCart,
  type Cart,
} from "./holds";
import { hashToken, newToken } from "./token";

// Places without a seat (free seating, design doc 05 §3): the buyer says how many of a ticket type they
// want, and that many places of the performance's capacity are held in the basket, with the same
// timer as seats. Counting is done on the locked performance row: two buyers asking for the last
// places in the same moment cannot both get them.

export type PlacesInput = {
  token: string | null;
  performanceId: string;
  ticketTypeId: string;
  /** How many of this ticket type the basket should hold for this performance (0 removes them). */
  quantity: number;
};

/**
 * Sets the number of places of a ticket type in the buyer's basket: starts a basket (without a valid
 * `token`) or changes theirs. All or nothing: `places_not_available` when fewer are left.
 */
export async function setPlaces(input: PlacesInput, now = new Date()): Promise<Cart> {
  const { quantity } = input;
  return db().transaction(async (tx) => {
    const found = await sellablePerformance(tx, input.performanceId, now);
    const [type] = await tx
      .select()
      .from(ticketType)
      .where(and(eq(ticketType.id, input.ticketTypeId), eq(ticketType.eventId, found.event.id), eq(ticketType.visibility, "public")));
    if (!type) throw new DomainError("ticket_type_not_found");
    const price = priceInZone(type, null);
    if (price === "unavailable") throw new DomainError("places_not_for_sale");

    // The basket before the performance, as in checkout: the other way round they could deadlock.
    let cart: typeof order.$inferSelect | null = await openCart(tx, input.token, now);
    // Everyone counting places of this performance waits here.
    // Capacity and plan are read under the lock: staff may be changing them.
    const locked = one(
      await tx
        .select({ capacity: performance.capacity, versionId: performance.seatingPlanVersionId })
        .from(performance)
        .where(eq(performance.id, found.performance.id))
        .for(PERFORMANCE_LOCK),
    );
    const { capacity } = locked;
    if (capacity === null || locked.versionId !== null) throw new DomainError("places_not_for_sale");

    let token: string | undefined;
    if (!cart) {
      if (quantity === 0) throw new DomainError("cart_not_found");
      token = newToken();
      cart = one(
        await tx
          .insert(order)
          .values({ accessTokenHash: hashToken(token), expiresAt: holdDeadline(now, await seatHoldMinutes(tx)) })
          .returning(),
      );
    } else {
      if (quantity > 0) cart = await restartIfEmpty(tx, cart, now);
      // One basket per event (design doc 05 §3).
      const [other] = await tx
        .select({ eventId: performance.eventId })
        .from(orderLine)
        .innerJoin(performance, eq(performance.id, orderLine.performanceId))
        .where(eq(orderLine.orderId, cart.id))
        .limit(1);
      if (other && other.eventId !== found.event.id) throw new DomainError("cart_other_event");
    }

    const [line] = await tx
      .select()
      .from(orderLine)
      .where(
        and(
          eq(orderLine.orderId, cart.id),
          eq(orderLine.performanceId, found.performance.id),
          eq(orderLine.ticketTypeId, type.id),
          isNull(orderLine.seatId),
          eq(orderLine.kind, "ticket"),
        ),
      );

    if (quantity > 0) {
      if (type.maxPerOrder !== null && quantity > type.maxPerOrder) throw new DomainError("cart_full");
      if ((await ticketsInCart(tx, cart.id, line?.id)) + quantity > ticketLimit(found.event.maxTicketsPerOrder))
        throw new DomainError("cart_full");

      // What others hold or bought, and the same places this basket already has of other types.
      const taken = (await placesTaken(tx, [found.performance.id], now, cart.id)).get(found.performance.id) ?? { held: 0, sold: 0 };
      const [own] = await tx
        .select({ n: sql<number>`coalesce(sum(${orderLine.quantity}), 0)::int` })
        .from(orderLine)
        .where(
          and(
            eq(orderLine.orderId, cart.id),
            eq(orderLine.performanceId, found.performance.id),
            isNull(orderLine.seatId),
            line ? ne(orderLine.id, line.id) : undefined,
          ),
        );
      const left = capacity - taken.held - taken.sold - own!.n;
      if (quantity > left) throw new DomainError("places_not_available", [{ path: "places", message: String(Math.max(0, left)) }]);

      // The ticket type's own cap for the whole performance, over every basket and order.
      if (type.maxPerPerformance !== null) {
        const others = await ticketsOfTypeAtPerformance(tx, found.performance.id, type.id, now, cart.id);
        if (others + quantity > type.maxPerPerformance) {
          throw new DomainError("places_not_available", [
            { path: "places", message: String(Math.max(0, type.maxPerPerformance - others)) },
          ]);
        }
      }
    }

    const unit = price ?? 0;
    if (quantity === 0) {
      if (line) await tx.delete(orderLine).where(eq(orderLine.id, line.id));
    } else if (line) {
      await tx
        .update(orderLine)
        .set({ quantity, unitPriceCents: unit, totalCents: unit * quantity })
        .where(eq(orderLine.id, line.id));
    } else {
      await tx.insert(orderLine).values({
        orderId: cart.id,
        performanceId: found.performance.id,
        ticketTypeId: type.id,
        unitPriceCents: unit,
        quantity,
        totalCents: unit * quantity,
      });
    }
    await recalculate(tx, cart.id);
    await announcePlaces(tx, found.performance.id, now);
    const [fresh] = await tx.select().from(order).where(eq(order.id, cart.id));
    return toCart(tx, fresh!, token);
  });
}
