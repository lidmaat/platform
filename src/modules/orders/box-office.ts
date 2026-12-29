import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import {
  type EarlyInfo,
  type EntryTimes,
  entryTimesOf,
  familySeats,
  type PassDate,
  priceInZone,
  type SeatStatus,
  soldOn,
} from "@/core/events";
import { type Locale } from "@/core/locale";
import { type LocalizedText } from "@/core/text";
import { holdDeadline, seatFree } from "@/core/orders";
import { splitCents } from "@/core/money";
import { ADVISORY_LOCKS, advisoryLock, db, one, type Tx } from "@/db";
import { event, order, orderLine, organization, payment, performance, performanceSeat, seat, venue } from "@/db/schema";
import { recordChange } from "@/modules/audit";
import { announcePlaces, announceSeatChanges } from "@/modules/events/live-seats";
import { PERFORMANCE_LOCK } from "@/modules/events/locks";
import { datesOfLines, passDatesOfTypes, placesTaken, shownPassDates } from "@/modules/events/places";
import { atCurrentPrice, listTicketTypes, subscriptionRates, type TicketType, ticketTypesForSale } from "@/modules/events/ticket-types";
import { refuseTooLittle } from "@/modules/payments/registry";
import { datesToSell, subscriptionDates } from "@/modules/subscriptions/read";
import { derivedToken, seal, hashToken, newToken } from "@/server/seal";
import { describe, nextOrderNumber, refuseIncomplete } from "./checkout";
import { confirmOrder } from "./confirm";
import { type ExtraChoice, extrasTotal, priceExtras, saveExtras } from "./extras";
import { dropHeldLines, refuseSingleSeats, singleSeatRuleOf } from "./holds";
import { overLimit } from "./limits";
import { seatHoldMinutes } from "./cart";
import { openDates, placesLeft } from "./places";
import { type OrderPrice, priceOrder, refuseBadCode, refuseOtherTotal, saveDiscounts } from "./discounts";
import { flexChoice } from "./flex";
import { liveAround, ORDER_TOKEN_PURPOSE } from "./shared";
import { subscriptionForBoxOffice } from "./subscriptions";

// Selling at the box office (design doc 05 §7, "Bestelling toevoegen"): staff pick seats or a number of places, a ticket type
// for each, the buyer and how they pay, and the order is made in one transaction, with no basket in between. Staff may
// do what buyers may not: sell blocked seats and box-office-only ticket types, sell outside the sale period, and leave a
// single seat after a warning. Cash (and an order with nothing to pay) is confirmed at once; `online` waits for
// the buyer to pay on the order page, with whichever provider is connected (payment.provider says which).

/** Who a sale at the desk is for when nobody gave a name (cash, no e-mail): the order still needs one. */
export const ANONYMOUS_BUYER = { firstName: "Kassaverkoop", lastName: "–" } as const;

export const BOX_OFFICE_PAYMENTS = ["cash", "online"] as const;
type BoxOfficePayment = (typeof BOX_OFFICE_PAYMENTS)[number];

export type BoxOfficeInput = {
  performanceId: string;
  /** Numbered seats, each with its ticket type. A name left out (here or below): the ticket is in the buyer's name. */
  seats: readonly { seatKey: string; ticketTypeId: string; attendeeName?: string }[];
  /** Free places (no seat), per ticket type: a family ticket is one, with a name for each of its people. */
  places: readonly { ticketTypeId: string; quantity: number; attendeeNames?: readonly string[] }[];
  /** Flex passes: the dates chosen for each, which need not be this one. */
  flexPasses?: readonly { ticketTypeId: string; performanceIds: readonly string[]; attendeeName?: string }[];
  /** Without an e-mail address the buyer gets no mail: the tickets are shown or printed. */
  buyer: { firstName: string; lastName: string; email: string | null; phone: string | null };
  locale: Locale;
  /** How the buyer pays; not used when there is nothing to pay. */
  payment: BoxOfficePayment;
  extras?: readonly ExtraChoice[];
  discountCode?: string | null;
  /** The total on the screen at the desk: another one is not sold (`price_changed`). */
  expectedTotalCents?: number;
  /** Staff saw the warning about single seats and chose anyway. */
  allowSingles?: boolean;
  /** Made up by the desk per sale: the same one again (its answer got lost) gives back the sale that was made. */
  requestId?: string;
};

export type BoxOfficeOrder = { id: string; number: string; status: "pending_payment" | "confirmed"; totalCents: number; token: string };

/** No order has this id: what "their own seats" are when the single-seat rule asks (a box office order has none yet). */
const NO_ORDER = "00000000-0000-0000-0000-000000000000";

export async function sellAtBoxOffice(input: BoxOfficeInput, actor: Actor, now = new Date()): Promise<BoxOfficeOrder> {
  const keys = [...new Set(input.seats.map((s) => s.seatKey))];
  if (keys.length !== input.seats.length) throw new DomainError("invalid_request", [{ path: "seats", message: "duplicate" }]);
  const places = input.places.filter((p) => p.quantity > 0);
  const flexPasses = input.flexPasses ?? [];
  if (keys.length === 0 && places.length === 0 && flexPasses.length === 0) throw new DomainError("no_seats_chosen");

  return db().transaction(async (tx) => {
    const before = await soldBefore(tx, input.requestId);
    if (before) return before;
    const [found] = await tx
      .select({ performance, event })
      .from(performance)
      .innerJoin(event, eq(event.id, performance.eventId))
      .where(eq(performance.id, input.performanceId));
    if (!found) throw new DomainError("performance_not_found");
    if (found.event.status !== "published" && found.event.status !== "closed") throw new DomainError("performance_not_on_sale");
    const performanceId = found.performance.id;
    const types = new Map(
      (
        await ticketTypesForSale(
          tx,
          found.event.id,
          [...input.seats, ...places, ...flexPasses].map((l) => l.ticketTypeId),
        )
      )
        .filter((t) => t.flexDates !== null || soldOn(t, performanceId))
        .map((t) => [t.id, t]),
    );
    const typeOf = (id: string, path: string) => {
      const type = types.get(id);
      if (!type) throw new DomainError("ticket_type_not_available", [{ path, message: "not_for_sale" }]);
      return type;
    };

    for (const l of [...input.seats, ...places])
      if (types.get(l.ticketTypeId)?.flexDates) throw new DomainError("flex_choice_invalid", [{ path: l.ticketTypeId, message: "dates" }]);
    const flex = flexPasses.map((f) => ({ ...f, dates: flexChoice(typeOf(f.ticketTypeId, f.ticketTypeId), f.performanceIds) }));

    // Everyone counting places or tickets of this performance waits here (like setPlaces and checkout).
    // Read again under the lock: staff may have changed its capacity or plan, or cancelled it, meanwhile.
    // A pass takes a place on all its dates: those too, in the same order as everyone.
    const dateIds = await datesOfLines(tx, [
      { performanceId, ticketTypeId: null },
      ...places.map((p) => ({ performanceId, ticketTypeId: p.ticketTypeId })),
      ...flex.flatMap((f) => f.dates.map((id) => ({ performanceId: id, ticketTypeId: null }))),
    ]);
    const lockedDates = await tx
      .select()
      .from(performance)
      .where(inArray(performance.id, dateIds))
      .orderBy(asc(performance.id))
      .for(PERFORMANCE_LOCK);
    found.performance = lockedDates.find((p) => p.id === performanceId)!;
    const flexDates = lockedDates.filter((d) => flex.some((f) => f.dates.includes(d.id)));
    if (flexDates.some((d) => d.eventId !== found.event.id)) throw new DomainError("flex_choice_invalid");
    if (flexDates.some((d) => d.seatingPlanId !== null)) throw new DomainError("places_not_for_sale");
    if (flexDates.some((d) => d.status === "cancelled")) throw new DomainError("performance_not_on_sale");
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
            orderId: performanceSeat.orderId,
            holdExpiresAt: performanceSeat.holdExpiresAt,
            blockReason: performanceSeat.blockReason,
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
    const taken = seats.filter((s) => s.status !== "blocked" && !seatFree(s, now));
    if (taken.length > 0)
      throw new DomainError(
        "seat_taken",
        taken.map((s) => ({ path: s.key, message: "taken" })),
      );
    if (rule && !input.allowSingles) await refuseSingleSeats(tx, rule, performanceId, keys, seats, NO_ORDER, now);

    // Known first: whoever sells one of the first tickets at the early price waits for this sale.
    const used = new Set([...input.seats, ...places, ...flexPasses].map((l) => l.ticketTypeId));
    for (const t of await atCurrentPrice(
      tx,
      [...types.values()].filter((t) => used.has(t.id)),
      now,
      true,
    ))
      types.set(t.id, t);
    const seatChoices = input.seats.map((choice) => {
      const s = seats.find((x) => x.key === choice.seatKey)!;
      const type = typeOf(choice.ticketTypeId, choice.seatKey);
      const price = priceInZone(type, s.zoneKey);
      if (price === "unavailable") throw new DomainError("ticket_type_not_available", [{ path: choice.seatKey, message: "not_for_sale" }]);
      return { performanceId, seat: s, type, price: price ?? 0, quantity: 1, names: [choice.attendeeName ?? ""] };
    });
    const { units, incomplete } = familySeats(
      seatChoices.map(({ type, price }) => ({ performanceId, ticketTypeId: type.id, persons: type.persons, price })),
    );
    refuseIncomplete(incomplete, [...types.values()]);
    const seatLines = seatChoices.map((l, i) => ({ ...l, unit: units[i]!.unit, family: units[i]!.group }));

    // Places: only for a performance without a plan, and not more than are left.
    if (places.length > 0 || flex.length > 0) {
      if (places.length > 0 && found.performance.seatingPlanId !== null) throw new DomainError("places_not_for_sale");
      const isPass = (p: (typeof places)[number]) => typeOf(p.ticketTypeId, p.ticketTypeId).passScan !== null;
      for (const date of lockedDates) {
        // The date itself, or another one that only the passes are for.
        const here = places
          .filter((p) => typeOf(p.ticketTypeId, p.ticketTypeId).visits === null)
          .filter((p) => date.id === performanceId || (isPass(p) && soldOn(types.get(p.ticketTypeId)!, date.id)));
        const wanted =
          here.reduce((sum, p) => sum + p.quantity * typeOf(p.ticketTypeId, p.ticketTypeId).persons, 0) +
          flex.filter((f) => f.dates.includes(date.id)).length;
        if (wanted === 0) continue;
        const left = await placesLeft(tx, [date], now);
        if (wanted > left) throw new DomainError("places_not_available", [{ path: "places", message: String(Math.max(0, left)) }]);
      }
    }
    const placeLines = places.map((p) => {
      const type = typeOf(p.ticketTypeId, p.ticketTypeId);
      const price = priceInZone(type, null);
      if (price === "unavailable") throw new DomainError("ticket_type_not_available", [{ path: p.ticketTypeId, message: "not_for_sale" }]);
      return {
        performanceId,
        seat: null,
        type,
        unit: price ?? 0,
        family: null,
        quantity: p.quantity,
        names: (p.attendeeNames ?? []).slice(0, p.quantity * type.persons),
      };
    });
    const flexLines = flex.flatMap((f, n) => {
      const type = typeOf(f.ticketTypeId, f.ticketTypeId);
      const price = priceInZone(type, null);
      if (price === "unavailable") throw new DomainError("ticket_type_not_available", [{ path: type.id, message: "not_for_sale" }]);
      const shares = splitCents(price ?? 0, f.dates.length);
      // Numbered after the family tickets, of which there are never more than seats.
      const line = { seat: null, type, family: seatLines.length + n, quantity: 1, names: [f.attendeeName ?? ""] };
      return f.dates.map((id, i) => ({ ...line, performanceId: id, unit: shares[i]! }));
    });
    const lines = [...seatLines, ...placeLines, ...flexLines];

    // The maximum of a ticket type (e.g. 20 free tickets), and one it shares with others, hold at the box office too.
    const open = openDates(lockedDates, now);
    const wanted = lines.map((l) => ({
      type: l.type,
      dates: open.filter((d) => (l.type.passScan ? soldOn(l.type, d.id) : d.id === l.performanceId)).map((d) => d.id),
      places: l.seat ? 1 : l.quantity * l.type.persons,
    }));
    const over = await overLimit(tx, found.event.id, wanted, now);
    if (over)
      throw new DomainError("ticket_type_limit", [
        { path: over.ticketTypeId, message: `max:${Math.floor(over.left / types.get(over.ticketTypeId)!.persons)}` },
      ]);

    const sold = await placeOrder(
      tx,
      input,
      found.event,
      lines.map(({ seat: s, ...l }) => ({ ...l, seatId: s?.seatId ?? null, seatKey: s?.key ?? null })),
      async (orderId, expiresAt) => {
        if (seats.length === 0) return;
        // A seat of a basket whose time is over leaves that basket (as in holdSeats).
        await dropHeldLines(tx, performanceId, seats);
        await tx
          .update(performanceSeat)
          .set({ status: "held" satisfies SeatStatus, orderId, holdExpiresAt: expiresAt, blockReason: null })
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
      },
      actor,
      now,
    );
    if (places.length > 0 || flex.length > 0) for (const id of dateIds) await announcePlaces(tx, id, now);
    return sold;
  });
}

/** What every sale at the desk has. */
type DeskInput = Pick<BoxOfficeInput, "buyer" | "locale" | "payment" | "extras" | "discountCode" | "expectedTotalCents" | "requestId">;

type SoldLine = {
  performanceId: string;
  seatId: string | null;
  seatKey: string | null;
  type: TicketType;
  unit: number;
  /** Which family ticket the seat is of, with a number. */
  family: number | null;
  quantity: number;
  names: readonly string[];
};

/** The sale made for this `requestId`, if any. Its order is found by its secret, which follows from the id. */
async function soldBefore(tx: Tx, requestId: string | undefined): Promise<BoxOfficeOrder | null> {
  if (!requestId) return null;
  const token = derivedToken(`box-office:${requestId}`);
  const hash = hashToken(token);
  // The first attempt may still be busy.
  await advisoryLock(tx, ADVISORY_LOCKS.boxOfficeSale, hash);
  const [made] = await tx.select().from(order).where(eq(order.accessTokenHash, hash));
  if (!made) return null;
  // Cancelled or run out since: not a sale to hand tickets for.
  if (made.status !== "pending_payment" && made.status !== "confirmed") throw new DomainError("order_not_payable");
  return { id: made.id, number: made.number!, status: made.status, totalCents: made.totalCents, token };
}

/** Makes the order of a sale at the desk: `holdFor` gives it its seats; paid in cash (or free) it is confirmed on the spot. */
async function placeOrder(
  tx: Tx,
  input: DeskInput,
  { id: eventId, title }: { id: string | null; title: LocalizedText },
  lines: readonly SoldLine[],
  holdFor: (orderId: string, expiresAt: Date) => Promise<void>,
  actor: Actor,
  now: Date,
): Promise<BoxOfficeOrder> {
  const [org] = await tx.select().from(organization).limit(1);
  const fallback = org?.defaultLocale ?? "nl";
  const vatRate = org?.vatLiable ? String(org.settings.defaultVatRate ?? 6) : null;
  const extras = await priceExtras(tx, eventId, input.extras ?? [], true);
  const price = await priceOrder(
    tx,
    lines.map((l) => ({ ...l, ticketTypeId: l.type.id })),
    input.discountCode,
    now,
    { placing: true, extrasCents: extrasTotal(extras) },
  );
  refuseBadCode(price);
  refuseOtherTotal(input.expectedTotalCents, price);
  const total = price.totalCents;
  if (input.payment === "online") await refuseTooLittle(tx, total);
  const token = input.requestId ? derivedToken(`box-office:${input.requestId}`) : newToken();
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
        subtotalCents: price.subtotalCents,
        discountCents: price.subtotalCents - total,
        totalCents: total,
        accessTokenHash: hashToken(token),
        accessTokenSealed: seal(token, ORDER_TOKEN_PURPOSE),
        expiresAt,
      })
      .returning(),
  );
  await saveDiscounts(tx, created.id, price);
  const familyIds = new Map(lines.map((l) => [l.family, randomUUID()]));
  await tx.insert(orderLine).values(
    lines.map((l, i) => ({
      orderId: created.id,
      performanceId: l.performanceId,
      ticketTypeId: l.type.id,
      seatId: l.seatId,
      quantity: l.seatId ? 1 : l.quantity * l.type.persons,
      familyId: l.family === null ? null : familyIds.get(l.family),
      unitPriceCents: l.unit,
      discountCents: price.perLine[i]!,
      totalCents: l.unit * l.quantity - price.perLine[i]!,
      vatRate,
      description: describe(title, l.type.name, fallback),
      attendeeNames: l.type.requiresAttendeeName ? [...l.names] : [],
    })),
  );
  await saveExtras(tx, created.id, extras, vatRate);
  await holdFor(created.id, expiresAt);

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

  await recordChange(tx, actor, {
    action: "order.create",
    entity: { type: "order", id: created.id, label: created.number },
    after: { channel: "box_office", payment: total === 0 ? "free" : input.payment, totalCents: total },
  });
  return { id: created.id, number: created.number!, status: paidNow ? "confirmed" : "pending_payment", totalCents: total, token };
}

export type SubscriptionSaleInput = DeskInput & {
  subscriptionId: string;
  /** Per seat its rate, for all dates of the subscription. */
  seats: readonly { seatKey: string; ticketTypeId: string; attendeeName?: string }[];
};

/** Sells a subscription at the desk: like `sellAtBoxOffice`, with every seat on all its dates. */
export async function sellSubscription(input: SubscriptionSaleInput, actor: Actor, now = new Date()): Promise<BoxOfficeOrder> {
  if (input.seats.length === 0) throw new DomainError("no_seats_chosen");
  if (new Set(input.seats.map((s) => s.seatKey)).size !== input.seats.length)
    throw new DomainError("invalid_request", [{ path: "seats", message: "duplicate" }]);
  return db().transaction(async (tx) => {
    const before = await soldBefore(tx, input.requestId);
    if (before) return before;
    const { title, lines, holdFor } = await subscriptionForBoxOffice(tx, input.subscriptionId, input.seats, now);
    return placeOrder(tx, input, { id: null, title }, lines, holdFor, actor, now);
  });
}

/** What a sale at the desk costs with its discounts, before it is made. What is not for sale is left to the sale itself. */
export async function quoteBoxOffice(
  input: Pick<BoxOfficeInput, "seats" | "places" | "flexPasses" | "extras" | "discountCode"> & {
    performanceId?: string;
    subscriptionId?: string;
  },
  now = new Date(),
): Promise<OrderPrice> {
  const q = db();
  const dates = input.subscriptionId
    ? datesToSell((await subscriptionDates(q, [input.subscriptionId])).get(input.subscriptionId) ?? [])
    : [];
  const at = dates[0]?.performanceId ?? input.performanceId;
  const [found] = at ? await q.select().from(performance).where(eq(performance.id, at)) : [];
  if (!found) throw new DomainError("performance_not_found");
  const types = input.subscriptionId
    ? await subscriptionRates(input.subscriptionId, q)
    : await atCurrentPrice(q, await listTicketTypes(found.eventId, q), now);
  const keys = input.seats.map((s) => s.seatKey);
  const zones =
    keys.length && found.seatingPlanVersionId
      ? await q
          .select({ key: seat.seatKey, zoneKey: seat.zoneKey })
          .from(seat)
          .where(and(eq(seat.seatingPlanVersionId, found.seatingPlanVersionId), inArray(seat.seatKey, keys)))
      : [];
  const choices = [...input.seats.map((s) => ({ ...s, quantity: 1 })), ...input.places.map((p) => ({ ...p, seatKey: null }))]
    .filter((l) => l.quantity > 0)
    .map((l) => {
      const type = types.find((t) => t.id === l.ticketTypeId);
      const price = type ? priceInZone(type, zones.find((z) => z.key === l.seatKey)?.zoneKey ?? null) : "unavailable";
      if (!type || price === "unavailable")
        throw new DomainError("ticket_type_not_available", [{ path: l.seatKey ?? l.ticketTypeId, message: "not_for_sale" }]);
      const { ticketTypeId, seatKey, quantity } = l;
      return { ticketTypeId, seatKey, quantity, performanceId: found.id, persons: seatKey === null ? 1 : type.persons, price: price ?? 0 };
    });
  const { units, incomplete } = familySeats(choices);
  refuseIncomplete(incomplete, types);
  const lines = choices.flatMap(({ ticketTypeId, seatKey, quantity, performanceId }, i) => {
    const { unit, group: family } = units[i]!;
    const line = { ticketTypeId, seatKey, quantity, family };
    if (dates.length === 0) return [{ ...line, performanceId, unit }];
    const shares = splitCents(unit, dates.length);
    return dates.map((d, n) => ({ ...line, performanceId: d.performanceId, unit: shares[n]! }));
  });
  for (const [n, f] of (input.flexPasses ?? []).entries()) {
    const type = types.find((t) => t.id === f.ticketTypeId);
    const price = type ? priceInZone(type, null) : "unavailable";
    if (!type || price === "unavailable")
      throw new DomainError("ticket_type_not_available", [{ path: f.ticketTypeId, message: "not_for_sale" }]);
    const ids = flexChoice(type, f.performanceIds);
    const shares = splitCents(price ?? 0, ids.length);
    const line = { ticketTypeId: type.id, seatKey: null, quantity: 1, family: choices.length + n };
    lines.push(...ids.map((performanceId, i) => ({ ...line, performanceId, unit: shares[i]! })));
  }
  const extras = await priceExtras(q, input.subscriptionId ? null : found.eventId, input.extras ?? []);
  return priceOrder(q, lines, input.discountCode, now, { extrasCents: extrasTotal(extras) });
}

export type BoxOfficePerformance = {
  id: string;
  eventId: string;
  startsAt: Date;
  eventTitle: LocalizedText;
  eventSlug: string;
  venueName: string | null;
  /** Free places (no plan): how many, and how many are left. Null when unlimited, or with a seating plan (`hasSeats`). */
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
    .where(and(liveAround(now), eq(performance.id, id)));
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
  /** What the price is until when, while an early one counts. */
  early: EarlyInfo | null;
  /** A family ticket: for this many people. */
  persons: number;
  /** A card for so many visits, which takes no place. */
  visits: number | null;
  /** A flex pass: staff choose this many of its dates (`performanceIds`, null = all of the event). */
  flexDates: number | null;
  performanceIds: string[] | null;
  /** Staff can fill in a name per ticket. */
  requiresAttendeeName: boolean;
  /** A pass: all its dates. */
  passDates: PassDate[] | null;
} & EntryTimes;

/** The ticket types the box office can sell for a date, and the flex passes: public and box-office-only, in their order. */
export async function boxOfficeTicketTypes(eventId: string, performanceId: string, now = new Date()): Promise<BoxOfficeTicketType[]> {
  const types = await atCurrentPrice(
    db(),
    (await listTicketTypes(eventId)).filter((t) => t.flexDates !== null || soldOn(t, performanceId)),
    now,
  );
  const passes = await passDatesOfTypes(
    db(),
    types.map((t) => t.id),
  );
  return types.map((t) => ({
    id: t.id,
    name: t.name,
    boxOfficeOnly: t.visibility === "box_office_only",
    priceCents: t.priceCents,
    zonePrices: t.zonePrices,
    early: t.early,
    persons: t.persons,
    visits: t.visits,
    flexDates: t.flexDates,
    performanceIds: t.dates && t.dates.map((d) => d.performanceId),
    requiresAttendeeName: t.requiresAttendeeName,
    passDates: shownPassDates(passes.get(t.id)),
    ...entryTimesOf(t, performanceId),
  }));
}
