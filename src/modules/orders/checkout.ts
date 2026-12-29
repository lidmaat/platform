import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { familySeats, passOnSale, placesPerTicket, priceInZone, soldOn, soldUntil } from "@/core/events";
import { LOCALES, type Locale } from "@/core/locale";
import { holdExpired, orderNumber } from "@/core/orders";
import { splitCents } from "@/core/money";
import { resolveText, type LocalizedText } from "@/core/text";
import { db, one, type Reader, type Tx } from "@/db";
import { order, orderLine, organization, performance, sequenceCounter, seat } from "@/db/schema";
import { PERFORMANCE_LOCK } from "@/modules/events/locks";
import { datesOfLines, passDatesOfTypes } from "@/modules/events/places";
import { atCurrentPrice, listTicketTypes, subscriptionRates, type TicketType } from "@/modules/events/ticket-types";
import { refuseTooLittle } from "@/modules/payments/registry";
import { hashToken, seal } from "@/server/seal";
import { type ExtraChoice, extrasTotal, priceExtras, saveExtras } from "./extras";
import { sellablePerformance } from "./holds";
import { hasLimits, overLimit } from "./limits";
import { openDates } from "./places";
import { cartSubscriptionId, openCart } from "./cart";
import { confirmOrder } from "./confirm";
import { type OrderPrice, priceOrder, refuseBadCode, refuseOtherTotal, saveDiscounts } from "./discounts";
import { ORDER_TOKEN_PURPOSE } from "./shared";
import { priceSubscription, type SubscriptionChoice } from "./subscriptions";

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
  choices: readonly { performanceId: string; seatKey: string; ticketTypeId: string; attendeeName?: string | null }[];
  /** Who the places without a seat are for, a name per ticket. */
  placeNames?: readonly { performanceId: string; ticketTypeId: string; names: readonly string[] }[];
  /** Who the flex passes are for, one name for all dates of the pass. */
  flexNames?: readonly { id: string; name: string }[];
  /** A subscription in the basket: the rate and the name per seat, for all its dates. */
  subscriptionSeats?: readonly SubscriptionChoice[];
  /** Bought next to the tickets (not next to a subscription). */
  extras?: readonly ExtraChoice[];
  /** The discount code the buyer typed. One that does not count: `discount_code_rejected`, nothing placed. */
  discountCode?: string | null;
  /** The total the buyer saw, discounts included. When today's prices add up to something else: `price_changed`, nothing placed. */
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

/** The first of these performances a buyer may order from; when there is none, why not for the first. */
async function sellableOnOne(tx: Tx, ids: readonly string[], now: Date) {
  let refused: DomainError | undefined;
  for (const id of ids) {
    try {
      return await sellablePerformance(tx, id, now);
    } catch (err) {
      if (!(err instanceof DomainError)) throw err;
      refused ??= err;
    }
  }
  throw refused ?? new DomainError("performance_not_found");
}

type Lines = Awaited<ReturnType<typeof linesOf>>;

const linesOf = (q: Reader, orderId: string) =>
  q
    .select({
      line: orderLine,
      seatKey: seat.seatKey,
      zoneKey: seat.zoneKey,
      eventId: performance.eventId,
      startsAt: performance.startsAt,
      endsAt: performance.endsAt,
      timeSlot: performance.timeSlot,
    })
    .from(orderLine)
    .innerJoin(performance, eq(performance.id, orderLine.performanceId))
    .leftJoin(seat, eq(seat.id, orderLine.seatId))
    .where(and(eq(orderLine.orderId, orderId), eq(orderLine.kind, "ticket")))
    .orderBy(asc(orderLine.createdAt), asc(orderLine.id));

/** The lines of a basket with tickets of one event: each with its ticket type, names and today's price. */
async function priceTickets(tx: Tx, cartId: string, lines: Lines, input: CheckoutInput, timeZone: string, now: Date) {
  // Still for sale: a performance may have closed while the buyer filled in the form.
  const passes = await passDatesOfTypes(
    tx,
    lines.map((l) => l.line.ticketTypeId),
  );
  const datesOf = (line: typeof orderLine.$inferSelect) =>
    passes.get(line.ticketTypeId ?? "")?.map((d) => d.performanceId) ?? [line.performanceId!];
  const performanceIds = await datesOfLines(
    tx,
    lines.map((l) => l.line),
  );
  let found: Awaited<ReturnType<typeof sellablePerformance>> | undefined;
  // Every one is checked; they are all of the same event. A pass needs one of its dates.
  for (const ids of new Map(lines.map((l) => [datesOf(l.line).join(), datesOf(l.line)])).values()) {
    const checked = await sellableOnOne(tx, ids, now);
    found ??= checked;
  }
  const theEvent = found!.event;
  const types = new Map((await listTicketTypes(theEvent.id, tx)).map((t) => [t.id, t]));

  // The choices must be about seats in this basket.
  const chosen = new Map<string, (typeof input.choices)[number]>();
  for (const c of input.choices) {
    const mine = lines.some((l) => l.line.performanceId === c.performanceId && l.seatKey === c.seatKey);
    if (!mine) throw new DomainError("seat_not_found", [{ path: c.seatKey, message: "not_in_basket" }]);
    chosen.set(`${c.performanceId}/${c.seatKey}`, c);
  }

  // Every line with its ticket type.
  const typed = lines.map((l) => {
    const choice = l.seatKey ? chosen.get(`${l.line.performanceId}/${l.seatKey}`) : undefined;
    const typeId = choice?.ticketTypeId ?? l.line.ticketTypeId;
    const type = typeId ? types.get(typeId) : undefined;
    const date = { id: l.line.performanceId!, startsAt: l.startsAt, endsAt: l.endsAt, timeSlot: l.timeSlot };
    const onSale = type?.passScan ? passOnSale(type, passes.get(type.id) ?? [], now) : !!type && soldUntil(type, date, timeZone) > now;
    // A flex pass is for free places on dates of the buyer's choice: seats would share the price of one pass.
    if (!type || !onSale || type.visibility !== "public" || !soldOn(type, date.id) || (l.seatKey && type.flexDates))
      throw new DomainError("ticket_type_not_available", [{ path: l.seatKey ?? typeId ?? "", message: "not_for_sale" }]);
    // A name per ticket, only when the ticket type asks for them.
    const given = l.seatKey
      ? [choice?.attendeeName ?? ""]
      : type.flexDates
        ? [input.flexNames?.find((n) => n.id === l.line.familyId)?.name ?? ""]
        : (input.placeNames?.find((n) => n.performanceId === date.id && n.ticketTypeId === type.id)?.names ?? []);
    const names = type.requiresAttendeeName ? given.slice(0, l.line.quantity).map((n) => n.trim()) : [];
    if (type.requiresAttendeeName && names.filter(Boolean).length < l.line.quantity)
      throw new DomainError("attendee_names_required", [{ path: l.seatKey ?? type.id, message: "name_required" }]);
    return { ...l, type, names };
  });

  // Limits of a ticket type: per order (here) and per performance (over everyone's baskets and orders).
  for (const [typeId, group] of Map.groupBy(typed, (p) => p.type.id)) {
    const { type } = group[0]!;
    const { minPerOrder, maxPerOrder } = type;
    const count = group.reduce((sum, p) => sum + p.line.quantity, 0) / placesPerTicket(type);
    if (minPerOrder !== null && count < minPerOrder) {
      throw new DomainError("ticket_type_limit", [{ path: typeId, message: `min:${minPerOrder}` }]);
    }
    if (maxPerOrder !== null && count > maxPerOrder) {
      throw new DomainError("ticket_type_limit", [{ path: typeId, message: `max:${maxPerOrder}` }]);
    }
  }
  const used = [...new Map(typed.map((p) => [p.type.id, p.type])).values()];
  // Cancelling a performance waits for this order, or this order sees the cancel. With a maximum, everyone counting tickets
  // of the performance waits here too (like `setPlaces`).
  const locked = await tx
    .select({ id: performance.id, status: performance.status, startsAt: performance.startsAt, endsAt: performance.endsAt })
    .from(performance)
    .where(inArray(performance.id, performanceIds))
    .orderBy(asc(performance.id))
    .for((await hasLimits(tx, theEvent.id, used)) ? PERFORMANCE_LOCK : "share");
  const cancelled = new Set(locked.filter((p) => p.status === "cancelled").map((p) => p.id));
  if (lines.some((l) => datesOf(l.line).every((id) => cancelled.has(id)))) throw new DomainError("performance_not_on_sale");
  const open = new Set(openDates(locked, now).map((p) => p.id));
  const wanted = typed.map((p) => ({
    type: p.type,
    dates: (passes.get(p.type.id)?.map((d) => d.performanceId) ?? [p.line.performanceId!]).filter((id) => open.has(id)),
    places: p.line.quantity,
  }));
  const over = await overLimit(tx, theEvent.id, wanted, now, eq(order.id, cartId));
  if (over)
    throw new DomainError("ticket_type_limit", [
      { path: over.ticketTypeId, message: `max:${Math.floor(over.left / types.get(over.ticketTypeId)!.persons)}` },
    ]);

  const atPrice = new Map((await atCurrentPrice(tx, used, now, true)).map((t) => [t.id, t]));
  return { title: theEvent.title, eventId: theEvent.id, priced: priceLines(typed.map((p) => ({ ...p, type: atPrice.get(p.type.id)! }))) };
}

/** Today's price of each line: seats of a family ticket share it, so there must be enough of them; the dates of a flex pass too. */
function priceLines<
  T extends {
    line: Pick<typeof orderLine.$inferSelect, "id" | "performanceId" | "quantity" | "familyId">;
    seatKey: string | null;
    zoneKey: string | null;
    type: TicketType;
  },
>(lines: readonly T[]) {
  const seats = familySeats(
    lines.map((l) => {
      const price = priceInZone(l.type, l.zoneKey);
      if (price === "unavailable")
        throw new DomainError("ticket_type_not_available", [{ path: l.seatKey ?? l.type.id, message: "not_for_sale" }]);
      // Places without a seat come as whole families already.
      return { performanceId: l.line.performanceId!, ticketTypeId: l.type.id, persons: l.seatKey ? l.type.persons : 1, price: price ?? 0 };
    }),
  );
  refuseIncomplete(
    seats.incomplete,
    lines.map((l) => l.type),
  );
  // By their lines in the order they were made: the same date gets the same share every time.
  const flexPasses = [
    ...Map.groupBy(
      lines.filter((l) => l.type.flexDates).map((l) => l.line),
      (l) => l.familyId,
    ).values(),
  ].map((own) => own.map((l) => l.id).sort());
  return lines.map((l, i) => {
    const { unit, group } = seats.units[i]!;
    const flex = flexPasses.findIndex((ids) => ids.includes(l.line.id));
    if (flex === -1) return { ...l, unit, family: group, quantity: l.seatKey ? 1 : l.line.quantity / l.type.persons };
    const ids = flexPasses[flex]!;
    // Numbered after the family tickets, of which there are never more than seats.
    return { ...l, unit: splitCents(unit, ids.length)[ids.indexOf(l.line.id)]!, family: lines.length + flex, quantity: 1 };
  });
}

/** Seats of a family ticket that do not make a whole family (`familySeats`). */
export function refuseIncomplete(ticketTypeId: string | null, types: readonly TicketType[]) {
  if (ticketTypeId)
    throw new DomainError("family_ticket_incomplete", [
      { path: ticketTypeId, message: String(types.find((t) => t.id === ticketTypeId)!.persons) },
    ]);
}

/**
 * What the basket costs with these ticket types and this code, before it is ordered. Only shows the price: nothing is
 * checked but that the types sell there, and nothing is kept for the buyer.
 */
export async function quoteCheckout(
  input: Pick<CheckoutInput, "token" | "choices" | "subscriptionSeats" | "extras" | "discountCode">,
  now = new Date(),
): Promise<OrderPrice> {
  const q = db();
  const [cart] = await q
    .select()
    .from(order)
    .where(and(eq(order.accessTokenHash, hashToken(input.token)), eq(order.status, "cart")));
  if (!cart || holdExpired(cart.expiresAt, now)) throw new DomainError("cart_not_found");
  const lines = await linesOf(q, cart.id);
  if (lines.length === 0) throw new DomainError("cart_empty");
  const subscriptionId = await cartSubscriptionId(q, cart.id);
  const eventId = lines[0]!.eventId;
  const types = subscriptionId
    ? await subscriptionRates(subscriptionId, q)
    : await atCurrentPrice(q, await listTicketTypes(eventId, q), now);
  const dates = subscriptionId ? Map.groupBy(lines, (l) => l.seatKey) : null;
  const typed = lines.map((l) => {
    const choice = dates
      ? input.subscriptionSeats?.find((c) => c.seatKey === l.seatKey)
      : input.choices.find((c) => c.performanceId === l.line.performanceId && c.seatKey === l.seatKey);
    const type = types.find((t) => t.id === (choice?.ticketTypeId ?? l.line.ticketTypeId));
    if (type?.visibility !== "public" || (l.seatKey && type.flexDates))
      throw new DomainError("ticket_type_not_available", [{ path: l.seatKey ?? type?.id ?? "", message: "not_for_sale" }]);
    return { ...l, type };
  });
  const priced = priceLines(typed).map((l, i) => {
    const own = dates?.get(l.seatKey);
    const unit = own ? splitCents(l.unit, own.length)[own.indexOf(lines[i]!)]! : l.unit;
    return {
      performanceId: l.line.performanceId!,
      ticketTypeId: l.type.id,
      seatKey: l.seatKey,
      family: l.family,
      unit,
      quantity: l.quantity,
    };
  });
  const extras = await priceExtras(q, subscriptionId ? null : eventId, input.extras ?? []);
  return priceOrder(q, priced, input.discountCode, now, { extrasCents: extrasTotal(extras) });
}

/** The order this basket became already: the answer to an earlier try got lost, or two came at once. */
async function orderedBefore(tx: Tx, token: string): Promise<PlacedOrder> {
  const [made] = await tx
    .select()
    .from(order)
    .where(and(eq(order.accessTokenHash, hashToken(token)), inArray(order.status, ["pending_payment", "confirmed"])));
  if (!made) throw new DomainError("cart_not_found");
  const status = made.status === "confirmed" ? "confirmed" : "pending_payment";
  return { number: made.number!, status, totalCents: made.totalCents, expiresAt: made.expiresAt! };
}

export async function checkout(input: CheckoutInput, now = new Date()): Promise<PlacedOrder> {
  return db().transaction(async (tx) => {
    const cart = await openCart(tx, input.token, now);
    if (!cart) return orderedBefore(tx, input.token);

    const lines = await linesOf(tx, cart.id);
    if (lines.length === 0) throw new DomainError("cart_empty");

    const [org] = await tx.select().from(organization).limit(1);
    const fallback = org?.defaultLocale ?? "nl";
    const timeZone = org?.timezone ?? "Europe/Brussels";
    const subscriptionId = await cartSubscriptionId(tx, cart.id);
    const { title, eventId, priced } = subscriptionId
      ? await priceSubscription(tx, cart.id, subscriptionId, lines, input.subscriptionSeats ?? [], now)
      : await priceTickets(tx, cart.id, lines, input, timeZone, now);
    const extras = await priceExtras(tx, eventId, input.extras ?? [], true);

    // After every other lock: discounts with a maximum are counted one order at a time.
    const price = await priceOrder(
      tx,
      priced.map((p) => ({
        performanceId: p.line.performanceId!,
        ticketTypeId: p.type.id,
        seatKey: p.seatKey,
        family: p.family,
        unit: p.unit,
        quantity: p.quantity,
      })),
      input.discountCode,
      now,
      { placing: true, extrasCents: extrasTotal(extras) },
    );
    refuseBadCode(price);
    refuseOtherTotal(input.expectedTotalCents, price);

    // The lines, with their snapshots.
    const vatRate = org?.vatLiable ? String(org.settings.defaultVatRate ?? 6) : null;
    const total = price.totalCents;
    await refuseTooLittle(tx, total);
    const familyIds = new Map(priced.map((p) => [p.family, randomUUID()]));
    for (const [i, p] of priced.entries()) {
      await tx
        .update(orderLine)
        .set({
          ticketTypeId: p.type.id,
          unitPriceCents: p.unit,
          discountCents: price.perLine[i]!,
          totalCents: p.unit * p.quantity - price.perLine[i]!,
          familyId: p.family === null ? null : familyIds.get(p.family),
          vatRate,
          description: describe(title, p.type.name, fallback),
          attendeeNames: p.names,
        })
        .where(eq(orderLine.id, p.line.id));
    }

    await saveExtras(tx, cart.id, extras, vatRate);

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
          subtotalCents: price.subtotalCents,
          discountCents: price.subtotalCents - total,
          totalCents: total,
          termsAcceptedAt: now,
          accessTokenSealed: seal(input.token, ORDER_TOKEN_PURPOSE),
        })
        .where(eq(order.id, cart.id))
        .returning(),
    );

    await saveDiscounts(tx, placed.id, price);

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
