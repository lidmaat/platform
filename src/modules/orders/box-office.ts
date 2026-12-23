import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import { LIVE_WINDOW_MS, priceInZone, type SeatStatus } from "@/core/events";
import { type Locale } from "@/core/locale";
import { type LocalizedText } from "@/core/text";
import { holdDeadline, holdExpired } from "@/core/orders";
import { db, one } from "@/db";
import { event, order, orderLine, organization, payment, performance, performanceSeat, seat, ticketType, venue } from "@/db/schema";
import { recordChange } from "@/modules/audit";
import { announcePlaces, announceSeatChanges } from "@/modules/events/live-seats";
import { PERFORMANCE_LOCK } from "@/modules/events/locks";
import { placesTaken } from "@/modules/events/places";
import { seal } from "@/server/seal";
import { describe, nextOrderNumber } from "./checkout";
import { confirmOrder } from "./confirm";
import { refuseSingleSeats, seatHoldMinutes, singleSeatRuleOf, ticketsOfTypeAtPerformance } from "./holds";
import { hashToken, newToken, ORDER_TOKEN_PURPOSE } from "./token";

// Selling at the box office (design doc 05 §7, "Bestelling toevoegen"): staff pick seats or a number of places, a ticket type
// for each, the buyer and how they pay, and the order is made in one transaction, with no basket in between. Staff may
// do what buyers may not: sell blocked seats and box-office-only ticket types, sell outside the sale period, and leave a
// single seat after a warning. Cash (and an order with nothing to pay) is confirmed at once; `online` waits for
// the buyer to pay on the order page, with whichever provider is connected (payment.provider says which).

/** Who a sale at the desk is for when nobody gave a name (cash, no e-mail): the order still needs one. */
export const ANONYMOUS_BUYER = { firstName: "Kassaverkoop", lastName: "–" } as const;

export const BOX_OFFICE_PAYMENTS = ["cash", "online"] as const;
export type BoxOfficePayment = (typeof BOX_OFFICE_PAYMENTS)[number];

export type BoxOfficeInput = {
  performanceId: string;
  /** Numbered seats, each with its ticket type. */
  seats: readonly { seatKey: string; ticketTypeId: string }[];
  /** Free places (no seat), per ticket type. */
  places: readonly { ticketTypeId: string; quantity: number }[];
  /** Without an e-mail address the buyer gets no mail: the tickets are shown or printed. */
  buyer: { firstName: string; lastName: string; email: string | null; phone: string | null };
  locale: Locale;
  /** How the buyer pays; not used when there is nothing to pay. */
  payment: BoxOfficePayment;
  /** Staff saw the warning about single seats and chose anyway. */
  allowSingles?: boolean;
};

export type BoxOfficeOrder = { id: string; number: string; status: "pending_payment" | "confirmed"; totalCents: number; token: string };

/** No order has this id: what "their own seats" are when the single-seat rule asks (a box office order has none yet). */
const NO_ORDER = "00000000-0000-0000-0000-000000000000";

export async function sellAtBoxOffice(input: BoxOfficeInput, actor: Actor, now = new Date()): Promise<BoxOfficeOrder> {
  const keys = [...new Set(input.seats.map((s) => s.seatKey))];
  if (keys.length !== input.seats.length) throw new DomainError("invalid_request", [{ path: "seats", message: "duplicate" }]);
  const places = input.places.filter((p) => p.quantity > 0);
  if (keys.length === 0 && places.length === 0) throw new DomainError("no_seats_chosen");

  return db().transaction(async (tx) => {
    const [found] = await tx
      .select({ performance, event })
      .from(performance)
      .innerJoin(event, eq(event.id, performance.eventId))
      .where(eq(performance.id, input.performanceId));
    if (!found) throw new DomainError("performance_not_found");
    if (found.event.status !== "published" && found.event.status !== "closed") throw new DomainError("performance_not_on_sale");
    const performanceId = found.performance.id;
    const types = new Map((await tx.select().from(ticketType).where(eq(ticketType.eventId, found.event.id))).map((t) => [t.id, t]));
    const typeOf = (id: string, path: string) => {
      const type = types.get(id);
      if (!type) throw new DomainError("ticket_type_not_available", [{ path, message: "not_for_sale" }]);
      return type;
    };

    // Everyone counting places or tickets of this performance waits here (like setPlaces and checkout).
    // Read again under the lock: staff may have changed its capacity or plan, or cancelled it, meanwhile.
    found.performance = one(await tx.select().from(performance).where(eq(performance.id, performanceId)).for(PERFORMANCE_LOCK));
    if (found.performance.status === "cancelled") throw new DomainError("performance_not_on_sale");

    // Seats: free, blocked or in a basket whose time is over. The single-seat rule reads the seats next to them too.
    const rule = keys.length
      ? await singleSeatRuleOf(tx, found.performance.seatingPlanVersionId, found.event.settings.preventSingleSeats)
      : null;
    const lockKeys = rule ? [...new Set([...keys, ...rule.near(keys)])] : keys;
    const locked = lockKeys.length
      ? await tx
          .select({
            seatId: performanceSeat.seatId,
            key: seat.seatKey,
            zoneKey: seat.zoneKey,
            status: performanceSeat.status,
            holdExpiresAt: performanceSeat.holdExpiresAt,
          })
          .from(performanceSeat)
          .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
          // The version as well: then Postgres finds the seats by (version, seat_key) instead of reading the whole hall.
          .where(
            and(
              eq(performanceSeat.performanceId, performanceId),
              found.performance.seatingPlanVersionId ? eq(seat.seatingPlanVersionId, found.performance.seatingPlanVersionId) : undefined,
              inArray(seat.seatKey, lockKeys),
            ),
          )
          .orderBy(asc(performanceSeat.seatId))
          .for("update", { of: [performanceSeat] })
      : [];
    const seats = locked.filter((s) => keys.includes(s.key));
    if (seats.length !== keys.length) throw new DomainError("seat_not_found");
    const taken = seats.filter((s) => s.status === "sold" || (s.status === "held" && !holdExpired(s.holdExpiresAt, now)));
    if (taken.length > 0)
      throw new DomainError(
        "seat_taken",
        taken.map((s) => ({ path: s.key, message: "taken" })),
      );
    if (rule && !input.allowSingles) await refuseSingleSeats(tx, rule, performanceId, keys, seats, NO_ORDER, now);

    const seatLines = input.seats.map((choice) => {
      const s = seats.find((x) => x.key === choice.seatKey)!;
      const type = typeOf(choice.ticketTypeId, choice.seatKey);
      const price = priceInZone(type, s.zoneKey);
      if (price === "unavailable") throw new DomainError("ticket_type_not_available", [{ path: choice.seatKey, message: "not_for_sale" }]);
      return { seat: s, type, unit: price ?? 0, quantity: 1 };
    });

    // Places: only for a performance without a plan, and not more than are left.
    if (places.length > 0) {
      const capacity = found.performance.capacity;
      if (capacity === null || found.performance.seatingPlanVersionId !== null) throw new DomainError("places_not_for_sale");
      const taken = (await placesTaken(tx, [performanceId], now)).get(performanceId) ?? { held: 0, sold: 0 };
      const left = capacity - taken.held - taken.sold;
      const wanted = places.reduce((sum, p) => sum + p.quantity, 0);
      if (wanted > left) throw new DomainError("places_not_available", [{ path: "places", message: String(Math.max(0, left)) }]);
    }
    const placeLines = places.map((p) => {
      const type = typeOf(p.ticketTypeId, p.ticketTypeId);
      const price = priceInZone(type, null);
      if (price === "unavailable") throw new DomainError("ticket_type_not_available", [{ path: p.ticketTypeId, message: "not_for_sale" }]);
      return { seat: null, type, unit: price ?? 0, quantity: p.quantity };
    });
    const lines = [...seatLines, ...placeLines];

    // A ticket type's cap for the whole performance (e.g. 20 free tickets) holds at the box office too.
    for (const [typeId, group] of Map.groupBy(lines, (l) => l.type.id)) {
      const max = types.get(typeId)!.maxPerPerformance;
      if (max === null) continue;
      const mine = group.reduce((sum, l) => sum + l.quantity, 0);
      const others = await ticketsOfTypeAtPerformance(tx, performanceId, typeId, now, NO_ORDER);
      if (others + mine > max) throw new DomainError("ticket_type_limit", [{ path: typeId, message: `max:${Math.max(0, max - others)}` }]);
    }

    const [org] = await tx.select().from(organization).limit(1);
    const fallback = org?.defaultLocale ?? "nl";
    const vatRate = org?.vatLiable ? String(org.settings.defaultVatRate ?? 6) : null;
    const total = lines.reduce((sum, l) => sum + l.unit * l.quantity, 0);
    const token = newToken();
    const expiresAt = holdDeadline(now, await seatHoldMinutes(tx));
    const created = one(
      await tx
        .insert(order)
        .values({
          number: await nextOrderNumber(tx, now, org?.timezone ?? "Europe/Brussels"),
          status: "pending_payment",
          channel: "box_office",
          buyerFirstName: input.buyer.firstName,
          buyerLastName: input.buyer.lastName,
          buyerEmail: input.buyer.email,
          buyerPhone: input.buyer.phone,
          locale: input.locale,
          subtotalCents: total,
          totalCents: total,
          accessTokenHash: hashToken(token),
          accessTokenSealed: seal(token, ORDER_TOKEN_PURPOSE),
          expiresAt,
        })
        .returning(),
    );
    await tx.insert(orderLine).values(
      lines.map((l) => ({
        orderId: created.id,
        performanceId,
        ticketTypeId: l.type.id,
        seatId: l.seat?.seatId ?? null,
        quantity: l.quantity,
        unitPriceCents: l.unit,
        totalCents: l.unit * l.quantity,
        vatRate,
        description: describe(found.event.title, l.type.name, fallback),
      })),
    );
    if (seats.length > 0) {
      // A seat of a basket whose time is over leaves that basket (as in holdSeats).
      const stale = seats.filter((s) => s.status === "held");
      if (stale.length > 0) {
        await tx.delete(orderLine).where(
          and(
            eq(orderLine.performanceId, performanceId),
            inArray(
              orderLine.seatId,
              stale.map((s) => s.seatId),
            ),
            sql`${orderLine.orderId} <> ${created.id}`,
          ),
        );
      }
      await tx
        .update(performanceSeat)
        .set({ status: "held" satisfies SeatStatus, orderId: created.id, holdExpiresAt: expiresAt, blockReason: null })
        .where(
          and(
            eq(performanceSeat.performanceId, performanceId),
            inArray(
              performanceSeat.seatId,
              seats.map((s) => s.seatId),
            ),
          ),
        );
      await announceSeatChanges(tx, performanceId, Object.fromEntries(seats.map((s) => [s.key, "held" as const])), now);
    }

    // Paid in cash (or nothing to pay): confirmed on the spot, the same step a payment takes online.
    const paidNow = total === 0 || input.payment === "cash";
    if (total > 0 && input.payment === "cash") {
      await tx.insert(payment).values({
        orderId: created.id,
        provider: "cash",
        method: "cash",
        amountCents: total,
        status: "paid",
        paidAt: now,
        receivedByUserId: actor.userId,
      });
    }
    if (paidNow) await confirmOrder(tx, created.id, now);
    if (places.length > 0) await announcePlaces(tx, performanceId, now);

    await recordChange(tx, actor, {
      action: "order.create",
      entity: { type: "order", id: created.id, label: created.number },
      after: { channel: "box_office", payment: total === 0 ? "free" : input.payment, totalCents: total },
    });
    return { id: created.id, number: created.number!, status: paidNow ? "confirmed" : "pending_payment", totalCents: total, token };
  });
}

export type BoxOfficePerformance = {
  id: string;
  eventId: string;
  startsAt: Date;
  eventTitle: LocalizedText;
  eventSlug: string;
  venueName: string | null;
  /** Free places (no plan): how many, and how many are left. Null with a seating plan. */
  capacity: number | null;
  placesLeft: number | null;
  hasSeats: boolean;
};

/** A performance the box office can sell (a published or closed event, not cancelled, started at most six hours ago), or null. */
export async function findBoxOfficePerformance(id: string, now = new Date()): Promise<BoxOfficePerformance | null> {
  const [row] = await db()
    .select({ performance, event, venueName: venue.name })
    .from(performance)
    .innerJoin(event, eq(event.id, performance.eventId))
    .leftJoin(venue, eq(venue.id, performance.venueId))
    .where(
      and(
        inArray(event.status, ["published", "closed"]),
        eq(performance.status, "scheduled"),
        gte(performance.startsAt, new Date(now.getTime() - LIVE_WINDOW_MS)),
        eq(performance.id, id),
      ),
    );
  if (!row) return null;
  const { performance: p, event: e, venueName } = row;
  const hasSeats = p.seatingPlanVersionId !== null;
  const t = (await placesTaken(db(), [p.id], now)).get(p.id) ?? { held: 0, sold: 0 };
  return {
    id: p.id,
    eventId: e.id,
    startsAt: p.startsAt,
    eventTitle: e.title,
    eventSlug: e.slug,
    venueName: venueName ?? null,
    capacity: hasSeats ? null : p.capacity,
    placesLeft: hasSeats || p.capacity === null ? null : Math.max(0, p.capacity - t.held - t.sold),
    hasSeats,
  };
}

export type BoxOfficeTicketType = {
  id: string;
  name: LocalizedText;
  boxOfficeOnly: boolean;
  /** The price without a zone (places, or a seat in no zone with its own price); null = free, "unavailable" = not sold there. */
  priceCents: number | null;
  zonePrices: Record<string, number | null>;
};

/** The ticket types the box office can sell for an event: public and box-office-only, in their order. */
export async function boxOfficeTicketTypes(eventId: string): Promise<BoxOfficeTicketType[]> {
  const rows = await db()
    .select()
    .from(ticketType)
    .where(eq(ticketType.eventId, eventId))
    .orderBy(asc(ticketType.sortOrder), asc(ticketType.createdAt));
  return rows.map((t) => ({
    id: t.id,
    name: t.name,
    boxOfficeOnly: t.visibility === "box_office_only",
    priceCents: t.priceCents,
    zonePrices: t.zonePrices,
  }));
}
