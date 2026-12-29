import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { isOver, passOnSale, priceInZone, soldOn, soldUntil } from "@/core/events";
import { ticketLimit } from "@/core/orders";
import { db, type Tx } from "@/db";
import { order, orderLine, performance } from "@/db/schema";
import { announcePlaces } from "@/modules/events/live-seats";
import { PERFORMANCE_LOCK } from "@/modules/events/locks";
import { placesTaken } from "@/modules/events/places";
import { keptForWaiting } from "@/modules/events/waiting";
import { atCurrentPrice, ticketTypesForSale } from "@/modules/events/ticket-types";
import { getRegional } from "@/modules/organization";
import { anyPerformance, sellablePerformance } from "./holds";
import { overLimit } from "./limits";
import { endOfferTime, openCart, recalculate, restartIfEmpty, refuseOtherEvent, startCart, ticketsInCart, toCart, type Cart } from "./cart";

// Places without a seat (free seating, design doc 05 §3): the buyer says how many of a ticket type they
// want, and that many places of the performance's capacity (none = unlimited) are held in the basket, with the same
// timer as seats. Counting is done on the locked performance row: two buyers asking for the last
// places in the same moment cannot both get them. A pass takes a place on each of its dates that is not over or cancelled:
// all those rows are locked, and it is one line in the basket whatever date's page it is changed from.

export type PlacesInput = {
  token: string | null;
  performanceId: string;
  ticketTypeId: string;
  /** How many tickets of this type the basket should hold for this performance (0 removes them). A family ticket is one. */
  quantity: number;
  /** An offer to someone on the waiting list, who these places are kept for. */
  forWaiting?: boolean;
};

/** Those that still take places: not over, not cancelled. */
export const openDates = <T extends Pick<typeof performance.$inferSelect, "status" | "startsAt" | "endsAt">>(
  performances: readonly T[],
  now: Date,
) => performances.filter((p) => p.status === "scheduled" && !isOver(p, now));

/** The fewest places left on one of these (locked) performances; one that is over or cancelled does not count. */
export async function placesLeft(
  tx: Tx,
  performances: readonly (typeof performance.$inferSelect)[],
  now: Date,
  exceptLine?: string,
): Promise<number> {
  const open = openDates(performances, now);
  const taken = await placesTaken(
    tx,
    open.map((p) => p.id),
    now,
    exceptLine,
  );
  return Math.min(...open.map((p) => (p.capacity ?? Infinity) - (taken.get(p.id)?.held ?? 0) - (taken.get(p.id)?.sold ?? 0)));
}

/** Whether one of these dates keeps its free places for its waiting list. */
export async function anyKept(tx: Tx, performanceIds: readonly string[], now: Date): Promise<boolean> {
  for (const id of performanceIds) if (await keptForWaiting(tx, id, now)) return true;
  return false;
}

/**
 * Sets the number of places of a ticket type in the buyer's basket: starts a basket (without a valid
 * `token`) or changes theirs. All or nothing: `places_not_available` when fewer are left.
 */
export async function setPlaces(input: PlacesInput, now = new Date()): Promise<Cart> {
  const { quantity } = input;
  return db().transaction(async (tx) => {
    const found = await (quantity > 0 ? sellablePerformance : anyPerformance)(tx, input.performanceId, now);
    const [type] = await atCurrentPrice(
      tx,
      (await ticketTypesForSale(tx, found.event.id, [input.ticketTypeId])).filter(
        (t) => t.id === input.ticketTypeId && (quantity === 0 || (t.visibility === "public" && t.flexDates === null)),
      ),
      now,
    );
    // Taken off this date or out of the shop meanwhile: a buyer can still empty their basket of it.
    if (!type || (quantity > 0 && !soldOn(type, found.performance.id))) throw new DomainError("ticket_type_not_found");
    const places = quantity * type.persons;
    const price = priceInZone(type, null);
    if (quantity > 0 && price === "unavailable") throw new DomainError("places_not_for_sale");

    // The basket before the performance, as in checkout: the other way round they could deadlock.
    let cart: typeof order.$inferSelect | null = await openCart(tx, input.token, now);
    const isPass = type.passScan !== null;
    const dateIds = isPass ? type.dates!.map((d) => d.performanceId) : [found.performance.id];
    // Everyone counting places of these performances waits here.
    // Capacity and plan are read under the lock: staff may be changing them.
    const locked = await tx
      .select()
      .from(performance)
      .where(inArray(performance.id, dateIds))
      .orderBy(asc(performance.id))
      .for(PERFORMANCE_LOCK);
    if (quantity > 0 && locked.some((p) => p.seatingPlanId !== null)) throw new DomainError("places_not_for_sale");
    const { timezone } = await getRegional(tx);
    const onSale = isPass ? passOnSale(type, locked, now) : soldUntil(type, found.performance, timezone) > now;
    if (quantity > 0 && !onSale) throw new DomainError("ticket_type_not_found");

    let token: string | undefined;
    if (!cart) {
      if (quantity === 0) throw new DomainError("cart_not_found");
      ({ cart, token } = await startCart(tx, now));
    } else {
      if (quantity > 0) cart = await restartIfEmpty(tx, cart, now);
      await refuseOtherEvent(tx, cart.id, found.event.id);
    }

    const [line] = await tx
      .select()
      .from(orderLine)
      .where(
        and(
          eq(orderLine.orderId, cart.id),
          isPass ? undefined : eq(orderLine.performanceId, found.performance.id),
          eq(orderLine.ticketTypeId, type.id),
          isNull(orderLine.seatId),
          eq(orderLine.kind, "ticket"),
        ),
      );

    if (quantity > 0) {
      if (type.maxPerOrder !== null && quantity > type.maxPerOrder) throw new DomainError("cart_full");
      if ((await ticketsInCart(tx, cart.id, line?.id)) + places > ticketLimit(found.event.maxTicketsPerOrder))
        throw new DomainError("cart_full");

      // What others hold or bought, and what this basket already has in its other lines.
      const more = places > (line?.quantity ?? 0);
      if (more && !input.forWaiting) cart = await endOfferTime(tx, cart, now);
      const kept =
        more &&
        !type.visits &&
        !input.forWaiting &&
        (await anyKept(
          tx,
          openDates(locked, now).map((p) => p.id),
          now,
        ));
      const left = type.visits ? Infinity : kept ? (line?.quantity ?? 0) : await placesLeft(tx, locked, now, line?.id);
      if (places > left) throw new DomainError("places_not_available", [{ path: "places", message: String(Math.max(0, left)) }]);

      // The maximum of the ticket type, and of those it shares one with, over every basket and order.
      const dates = openDates(locked, now).map((p) => p.id);
      const over = await overLimit(tx, found.event.id, [{ type, dates, places }], now, line && eq(orderLine.id, line.id));
      if (over) throw new DomainError("places_not_available", [{ path: "places", message: String(over.left) }]);
    }

    const unit = price === "unavailable" ? 0 : (price ?? 0);
    const values = { quantity: places, unitPriceCents: unit, totalCents: unit * quantity };
    if (quantity === 0) {
      if (line) await tx.delete(orderLine).where(eq(orderLine.id, line.id));
    } else if (line) {
      await tx.update(orderLine).set(values).where(eq(orderLine.id, line.id));
    } else {
      await tx.insert(orderLine).values({
        orderId: cart.id,
        performanceId: found.performance.id,
        ticketTypeId: type.id,
        ...values,
      });
    }
    await recalculate(tx, cart.id);
    for (const id of dateIds.toSorted()) await announcePlaces(tx, id, now);
    const [fresh] = await tx.select().from(order).where(eq(order.id, cart.id));
    return toCart(tx, fresh!, token, now);
  });
}
