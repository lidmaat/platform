import { and, asc, count, desc, eq, ilike, inArray, ne, or, sql } from "drizzle-orm";
import { containsPattern, type LocalizedText } from "@/core/text";
import type { Actor } from "@/core/audit";
import { ROUTES } from "@/core/constants";
import { DomainError } from "@/core/errors";
import { type PassDate } from "@/core/events";
import { type Locale } from "@/core/locale";
import { type OrderChannel, type OrderStatus, type TicketStatus } from "@/core/orders";
import { type PaymentProvider, type PaymentStatus, REFUND_ATTENTION_AFTER_MS } from "@/core/payments";
import { db, lockRow, type Tx } from "@/db";
import { event, extraItem, order, orderLine, payment, performance, performanceSeat, seat, ticket, ticketType } from "@/db/schema";
import { announcePlaces, announceSeats, freeSeats } from "@/modules/events/live-seats";
import { datesOfLines, passDatesOfTypes, shownPassDates } from "@/modules/events/places";
import { providerById } from "@/modules/payments/registry";
import { recordChange } from "@/modules/audit";
import { listOrderMails, type MailRow, originalOrderMail } from "@/modules/mail/log";
import { queueEmail } from "@/modules/mail/send";
import { splitCents } from "@/core/money";
import { mailConfirmation } from "./confirm";
import { discountsOfOrder } from "./discounts";
import { extrasOfOrder } from "./extras";
import { unsealOrNull } from "@/server/seal";
import { addRefund, listRefunds, type OrderRefundResult, refundOrderViaProvider, refundState, type RefundView } from "./refunds";
import { announceOrder, fullName, ORDER_TOKEN_PURPOSE, seatColumns, type SeatLabel, seatOf, visitsOf } from "./shared";

// Orders as staff see and handle them (design doc 05 §5, page /dashboard/tickets/orders): finding one, reading it,
// cancelling it, a note, and sending its tickets again. Buyers never come here (see ./view.ts).

export const ORDER_PAGE_SIZE = 50;

export type OrderFilters = {
  /** Part of the number, the buyer's name or e-mail address. */
  q?: string;
  status?: Exclude<OrderStatus, "cart">;
  /** Only orders with a payment that needs a person (paid after the order ran out). */
  attention?: boolean;
  /** Only orders for this event. */
  eventId?: string;
};

export type OrderRow = {
  id: string;
  number: string;
  status: OrderStatus;
  channel: OrderChannel;
  buyerName: string;
  buyerEmail: string;
  totalCents: number;
  createdAt: Date;
  /** Null for an order that ran out: its lines are gone. */
  eventTitle: LocalizedText | null;
  needsAttention: boolean;
};

// Written out with its own aliases: drizzle leaves the table name off a column in a query on one table, which would
// make "id" ambiguous inside the subqueries.
const needsAttention = sql`${payment.providerData}->>'needsAttention' = 'true'`;
// An order needs a person for a payment that came in after it ran out, or for a refund through the provider that the
// provider has not answered about for a while (refundNeedsAttention in src/core/payments.ts, the same rule in SQL).
const ATTENTION = sql<boolean>`(exists (select 1 from payment p where p.order_id = "order"."id" and p.provider_data->>'needsAttention' = 'true')
  or exists (select 1 from refund r join payment p on p.id = r.payment_id where p.order_id = "order"."id"
    and r.status = 'pending' and r.mode = 'api'
    and coalesce(r.checked_at, r.created_at) < now() - interval '${sql.raw(String(REFUND_ATTENTION_AFTER_MS / 1000))} seconds'))`;

/** Newest first. Baskets that were never ordered do not show, nor orders that ran out unpaid unless `status` asks for them. */
export async function listOrders(filters: OrderFilters, page: number): Promise<{ orders: OrderRow[]; total: number }> {
  const q = filters.q?.trim();
  const where = and(
    ne(order.status, "cart"),
    // An order that ran out unpaid is no sale: only shown when asked for by its status, or when money came in after all.
    filters.status ? eq(order.status, filters.status) : or(ne(order.status, "expired"), ATTENTION),
    filters.attention ? ATTENTION : undefined,
    filters.eventId
      ? sql`exists (select 1 from order_line ol join performance p on p.id = ol.performance_id where ol.order_id = "order"."id" and p.event_id = ${filters.eventId})`
      : undefined,
    q
      ? or(
          ilike(order.number, containsPattern(q)),
          ilike(order.buyerEmail, containsPattern(q)),
          ilike(sql`${order.buyerFirstName} || ' ' || ${order.buyerLastName}`, containsPattern(q)),
        )
      : undefined,
  );
  const [rows, [total]] = await Promise.all([
    db()
      .select({
        id: order.id,
        number: order.number,
        status: order.status,
        channel: order.channel,
        first: order.buyerFirstName,
        last: order.buyerLastName,
        email: order.buyerEmail,
        totalCents: order.totalCents,
        createdAt: order.createdAt,
        // Of a subscription its own name: its dates may be of several events.
        eventTitle: sql<LocalizedText | null>`(
          select coalesce(s.name, e.title) from order_line ol
          join performance p on p.id = ol.performance_id
          join event e on e.id = p.event_id
          left join ticket_type tt on tt.id = ol.ticket_type_id
          left join subscription s on s.id = tt.subscription_id
          where ol.order_id = "order"."id" order by ol.created_at, ol.id limit 1)`,
        attention: ATTENTION,
      })
      .from(order)
      .where(where)
      .orderBy(desc(order.createdAt), desc(order.id))
      .limit(ORDER_PAGE_SIZE)
      .offset((page - 1) * ORDER_PAGE_SIZE),
    db().select({ n: count() }).from(order).where(where),
  ]);
  return {
    total: total?.n ?? 0,
    orders: rows.map((r) => ({
      id: r.id,
      number: r.number ?? "",
      status: r.status,
      channel: r.channel,
      buyerName: fullName(r.first, r.last),
      buyerEmail: r.email ?? "",
      totalCents: r.totalCents,
      createdAt: r.createdAt,
      eventTitle: r.eventTitle,
      needsAttention: r.attention,
    })),
  };
}

export type OrderDetail = {
  id: string;
  number: string;
  status: OrderStatus;
  channel: OrderChannel;
  locale: Locale;
  buyer: { firstName: string; lastName: string; email: string; phone: string | null };
  /** What came off the prices of the lines, together the `discountCents` of the lines. */
  discounts: { name: LocalizedText; code: string | null; amountCents: number }[];
  totalCents: number;
  createdAt: Date;
  confirmedAt: Date | null;
  cancelledAt: Date | null;
  /** Until when an order that waits for payment holds its seats. */
  expiresAt: Date | null;
  internalNote: string | null;
  /** The buyer's own page (tickets, PDF, paying), for staff to open; null for an order from before its secret was kept. */
  buyerPage: string | null;
  lines: {
    id: string;
    eventTitle: LocalizedText;
    eventSlug: string;
    startsAt: Date;
    /** A pass: all the dates it is for. */
    passDates: PassDate[] | null;
    ticketTypeName: LocalizedText;
    /** Tickets: a family ticket without seats is one, for `persons` people. */
    quantity: number;
    persons: number;
    seat: SeatLabel;
    unitPriceCents: number;
    discountCents: number;
    totalCents: number;
  }[];
  tickets: {
    id: string;
    status: TicketStatus;
    ticketTypeName: LocalizedText;
    /** Whose ticket it is, when that was filled in; else it is in the buyer's name. */
    attendeeName: string | null;
    /** The ticket type asks for a name. */
    asksName: boolean;
    seat: SeatLabel;
    checkedInAt: Date | null;
    /** What the ticket cost: its share of its order line. */
    priceCents: number;
    /** The tickets of one family ticket have the same one: they are only cancelled together. */
    familyId: string | null;
    /** The date it is for (of a pass: the one it was sold on). */
    startsAt: Date;
    /** A card for a number of visits: how many, and how many were used. */
    visits: { total: number; used: number } | null;
  }[];
  extras: {
    id: string;
    name: LocalizedText;
    quantity: number;
    unitPriceCents: number;
    totalCents: number;
    /** The bought ones, once the order is confirmed. */
    items: { id: string; status: TicketStatus; handedOutAt: Date | null }[];
  }[];
  payments: {
    id: string;
    provider: PaymentProvider;
    status: PaymentStatus;
    amountCents: number;
    createdAt: Date;
    paidAt: Date | null;
    needsAttention: boolean;
    refundedCents: number;
    /** How much a person can still record as paid back (see refundableCents in src/core/payments.ts). */
    refundableCents: number;
    refunds: RefundView[];
    /** Whether this payment's provider can pay back through its own API (refundViaProvider). */
    providerRefunds: boolean;
  }[];
  mails: MailRow[];
};

/** The buyer's secret, for a link to their page; null when there is none or it cannot be opened (another secret). */
const buyerToken = (sealed: string | null): string | null => (sealed ? (unsealOrNull(sealed, ORDER_TOKEN_PURPOSE) as string | null) : null);

/**
 * One order for the staff. `buyerPage` holds the order's secret (its tickets and QR codes): only with
 * `withBuyerPage` (staff who may create orders, and so hand tickets out anyway); else null.
 */
export async function getOrderDetail(id: string, options: { withBuyerPage: boolean }): Promise<OrderDetail | null> {
  const [row] = await db().select().from(order).where(eq(order.id, id));
  if (!row || row.status === "cart" || !row.number) return null;
  const token = options.withBuyerPage ? buyerToken(row.accessTokenSealed) : null;
  const [lines, tickets, payments] = await Promise.all([
    db()
      .select({
        id: orderLine.id,
        eventTitle: event.title,
        eventSlug: event.slug,
        startsAt: performance.startsAt,
        ticketTypeId: ticketType.id,
        ticketTypeName: ticketType.name,
        quantity: sql<number>`case when ${orderLine.seatId} is null then ${orderLine.quantity} / ${ticketType.persons} else 1 end`,
        persons: ticketType.persons,
        ...seatColumns,
        unitPriceCents: orderLine.unitPriceCents,
        discountCents: orderLine.discountCents,
        totalCents: orderLine.totalCents,
      })
      .from(orderLine)
      .innerJoin(performance, eq(performance.id, orderLine.performanceId))
      .innerJoin(event, eq(event.id, performance.eventId))
      .innerJoin(ticketType, eq(ticketType.id, orderLine.ticketTypeId))
      .leftJoin(seat, eq(seat.id, orderLine.seatId))
      .where(and(eq(orderLine.orderId, id), eq(orderLine.kind, "ticket")))
      .orderBy(asc(performance.startsAt), asc(orderLine.createdAt), asc(orderLine.id)),
    db()
      .select({
        id: ticket.id,
        status: ticket.status,
        ticketTypeName: ticketType.name,
        attendeeName: ticket.attendeeName,
        asksName: ticketType.requiresAttendeeName,
        ...seatColumns,
        checkedInAt: ticket.firstCheckedInAt,
        familyId: ticket.familyId,
        startsAt: performance.startsAt,
        visits: ticketType.visits,
        visited: visitsOf,
        lineId: orderLine.id,
        lineTotalCents: orderLine.totalCents,
        lineQuantity: orderLine.quantity,
        persons: ticketType.persons,
      })
      .from(ticket)
      .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
      .innerJoin(performance, eq(performance.id, ticket.performanceId))
      .innerJoin(ticketType, eq(ticketType.id, ticket.ticketTypeId))
      .leftJoin(seat, eq(seat.id, ticket.seatId))
      .where(eq(orderLine.orderId, id))
      .orderBy(asc(ticket.createdAt), asc(ticket.id)),
    db().select().from(payment).where(eq(payment.orderId, id)).orderBy(desc(payment.createdAt)),
  ]);
  const [discounts, extras, money, refunds, mails, passes] = await Promise.all([
    discountsOfOrder(db(), id),
    extrasOfOrder(db(), id),
    refundState(db(), id),
    listRefunds(payments.map((p) => p.id)),
    listOrderMails(id),
    passDatesOfTypes(
      db(),
      lines.map((l) => l.ticketTypeId),
    ),
  ]);
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    channel: row.channel,
    locale: row.locale,
    buyer: { firstName: row.buyerFirstName ?? "", lastName: row.buyerLastName ?? "", email: row.buyerEmail ?? "", phone: row.buyerPhone },
    discounts,
    totalCents: row.totalCents,
    createdAt: row.createdAt,
    confirmedAt: row.confirmedAt,
    cancelledAt: row.cancelledAt,
    expiresAt: row.expiresAt,
    internalNote: row.internalNote,
    buyerPage: token ? ROUTES.order(token) : null,
    lines: lines.map(({ ticketTypeId, ...l }) => ({ ...l, seat: seatOf(l), passDates: shownPassDates(passes.get(ticketTypeId)) })),
    tickets: tickets.map(({ lineId, lineTotalCents, lineQuantity, persons, visits, visited, ...t }) => {
      // To the cent: the line over its (family) tickets, and a family ticket over its people.
      const size = t.familyId && !t.label ? persons : 1;
      const index = tickets.filter((x) => x.lineId === lineId).findIndex((x) => x.id === t.id);
      const own = splitCents(lineTotalCents, lineQuantity / size)[Math.floor(index / size)]!;
      return {
        ...t,
        seat: seatOf(t),
        priceCents: splitCents(own, size)[index % size]!,
        visits: visits === null ? null : { total: visits, used: visited },
      };
    }),
    // Without the codes: those are the buyer's (`buyerPage`).
    extras: extras.map((e) => ({ ...e, items: e.items.map(({ id, status, handedOutAt }) => ({ id, status, handedOutAt })) })),
    payments: payments.map((p) => ({
      id: p.id,
      provider: p.provider,
      status: p.status,
      amountCents: p.amountCents,
      createdAt: p.createdAt,
      paidAt: p.paidAt,
      needsAttention: p.providerData.needsAttention === true,
      ...money.get(p.id)!,
      refunds: refunds.get(p.id) ?? [],
      providerRefunds: providerById(p.provider)?.refund != null,
    })),
    mails,
  };
}

/** How many orders wait for a person (paid after they ran out): for a mark on the menu and the overview. */
export async function countNeedingAttention(): Promise<number> {
  const [row] = await db().select({ n: count() }).from(order).where(ATTENTION);
  return row?.n ?? 0;
}

const live = ["open", "pending"] as const;

export type CancelInput = {
  /**
   * Valid tickets and extras of a confirmed order to cancel; the others stay valid. Both left out (or all of them): the
   * whole order. A family ticket or flex pass goes as a whole.
   */
  ticketIds?: string[];
  extraItemIds?: string[];
  /**
   * Money paid back for this. By default it was paid back outside Lidmaat and is only recorded (see addRefund). With
   * `viaProvider` Lidmaat pays it back through the payment provider once the cancelling is done (refundOrderViaProvider);
   * `"all"` is then everything that can go back after the cancelling.
   */
  refund?: { amountCents: number | "all"; reason?: string | null; viaProvider?: boolean };
  /** Refuse an order that was paid in the meantime. */
  onlyUnpaid?: boolean;
  /** Why, for the buyer's mail. */
  because?: "performance_cancelled";
};

/**
 * Cancels an order that is confirmed or waits for payment, or some of the tickets of a confirmed order. Cancelled
 * tickets stop being valid and their seats or places are free again; the buyer is told. Cancelling the whole order also
 * gives up a payment still open. Money is only recorded as paid back when `refund` says so: a person pays it back.
 */
export async function cancelOrder(orderId: string, input: CancelInput, actor: Actor, now = new Date()): Promise<OrderRefundResult | null> {
  // What goes back through the provider, known inside the transaction (after the cancelling): see below.
  let viaProviderCents = 0;
  await db().transaction(async (tx) => {
    const row = await lockRow(tx, order, orderId, "order_not_found");
    if (row.status !== "pending_payment" && (row.status !== "confirmed" || input.onlyUnpaid))
      throw new DomainError("order_not_cancellable");

    const valid = await tx
      .select({
        id: ticket.id,
        performanceId: ticket.performanceId,
        ticketTypeId: ticket.ticketTypeId,
        seatId: ticket.seatId,
        familyId: ticket.familyId,
      })
      .from(ticket)
      .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
      .where(and(eq(orderLine.orderId, orderId), eq(ticket.status, "valid")))
      .for("update", { of: ticket });
    const validExtras = await tx
      .select({ id: extraItem.id })
      .from(extraItem)
      .innerJoin(orderLine, eq(orderLine.id, extraItem.orderLineId))
      .where(and(eq(orderLine.orderId, orderId), eq(extraItem.status, "valid")))
      .for("update", { of: extraItem });
    const wanted = input.ticketIds || input.extraItemIds ? new Set([...(input.ticketIds ?? []), ...(input.extraItemIds ?? [])]) : null;
    const chosen = wanted ? valid.filter((t) => wanted.has(t.id)) : valid;
    const chosenExtras = wanted ? validExtras.filter((e) => wanted.has(e.id)) : validExtras;
    if (wanted && (wanted.size === 0 || chosen.length + chosenExtras.length !== wanted.size))
      throw new DomainError("ticket_not_cancellable");
    const families = new Set(chosen.flatMap((t) => t.familyId ?? []));
    // Only a cancelled date takes one ticket out of a flex pass.
    if (!input.because && valid.some((t) => t.familyId && families.has(t.familyId) && !chosen.includes(t)))
      throw new DomainError("family_ticket_whole");
    const whole = chosen.length === valid.length && chosenExtras.length === validExtras.length;

    // The seats to give back: all of the order's, or those of the chosen tickets.
    const seatsOfChosen = chosen.filter((t) => t.seatId).map((t) => sql`(${t.performanceId}::uuid, ${t.seatId}::uuid)`);
    const seatFilter = and(
      eq(performanceSeat.orderId, orderId),
      inArray(performanceSeat.status, ["held", "sold"]),
      whole
        ? undefined
        : seatsOfChosen.length
          ? sql`(${performanceSeat.performanceId}, ${performanceSeat.seatId}) in (${sql.join(seatsOfChosen, sql`, `)})`
          : sql`false`,
    );
    const freed = await freeSeats(tx, seatFilter);
    if (chosen.length > 0) {
      await tx
        .update(ticket)
        .set({ status: "cancelled" })
        .where(
          inArray(
            ticket.id,
            chosen.map((t) => t.id),
          ),
        );
    }
    if (chosenExtras.length > 0)
      await tx
        .update(extraItem)
        .set({ status: "cancelled" })
        .where(
          inArray(
            extraItem.id,
            chosenExtras.map((e) => e.id),
          ),
        );
    if (whole) {
      await tx
        .update(payment)
        .set({ status: "cancelled" })
        .where(and(eq(payment.orderId, orderId), inArray(payment.status, [...live])));
      await tx.update(order).set({ status: "cancelled", cancelledAt: now, expiresAt: null }).where(eq(order.id, orderId));
    }

    // Whoever is looking at the seat map or the order page sees it at once; places have no seat to name.
    await announceSeats(tx, freed, now);
    const lines = whole
      ? await tx
          .selectDistinct({ performanceId: orderLine.performanceId, ticketTypeId: orderLine.ticketTypeId })
          .from(orderLine)
          .where(and(eq(orderLine.orderId, orderId), eq(orderLine.kind, "ticket")))
      : chosen;
    for (const performanceId of await datesOfLines(tx, lines)) await announcePlaces(tx, performanceId, now);
    await announceOrder(tx, orderId, whole ? "cancelled" : row.status);

    if (input.refund?.viaProvider) {
      // Refused here, before the cancelling is committed: not after it, when the money cannot be paid back anymore.
      const most = [...(await refundState(tx, orderId)).values()].reduce((sum, m) => sum + m.refundableCents, 0);
      if (input.refund.amountCents !== "all" && input.refund.amountCents > most)
        throw new DomainError("refund_too_high", [{ path: "amountCents", message: String(most) }]);
      viaProviderCents = input.refund.amountCents === "all" ? most : input.refund.amountCents;
    } else if (input.refund && input.refund.amountCents !== "all")
      await addRefund(tx, orderId, { ...input.refund, amountCents: input.refund.amountCents }, actor);
    const refundCents = input.refund?.viaProvider
      ? viaProviderCents || undefined
      : typeof input.refund?.amountCents === "number"
        ? input.refund.amountCents
        : undefined;
    if (row.buyerEmail && row.buyerFirstName && row.number) {
      const mail = { to: row.buyerEmail, locale: row.locale, orderId };
      const data = {
        firstName: row.buyerFirstName,
        number: row.number,
        refundCents,
        ...(input.refund?.viaProvider && refundCents ? { refundSoon: true } : {}),
        ...(input.because ? { performanceCancelled: true } : {}),
      };
      if (whole) await queueEmail({ ...mail, template: "orderCancelled", data }, tx);
      else {
        const token = buyerToken(row.accessTokenSealed) ?? undefined;
        await queueEmail(
          { ...mail, template: "ticketsCancelled", data: { ...data, count: chosen.length, extras: chosenExtras.length, token } },
          tx,
        );
      }
    }
    await recordChange(
      tx,
      actor,
      whole
        ? {
            action: "order.cancel",
            entity: { type: "order", id: orderId, label: row.number },
            extra: { status: { from: row.status, to: "cancelled" } },
          }
        : {
            action: "order.tickets_cancel",
            entity: { type: "order", id: orderId, label: row.number },
            extra: {
              ...(chosen.length ? { validTickets: { from: valid.length, to: valid.length - chosen.length } } : {}),
              ...(chosenExtras.length ? { validExtras: { from: validExtras.length, to: validExtras.length - chosenExtras.length } } : {}),
            },
          },
    );
  });
  if (!input.refund?.viaProvider || viaProviderCents <= 0) return null;
  return refundOrderViaProvider(orderId, viaProviderCents, input.refund.reason?.trim() || null, actor);
}

/** The staff's own note on an order (never shown to the buyer); empty removes it. */
export async function setOrderNote(orderId: string, note: string | null, actor: Actor): Promise<void> {
  const next = note?.trim() || null;
  await db().transaction(async (tx) => {
    const row = await lockRow(tx, order, orderId, "order_not_found");
    await tx.update(order).set({ internalNote: next }).where(eq(order.id, orderId));
    await recordChange(tx, actor, {
      action: "order.note_update",
      entity: { type: "order", id: orderId, label: row.number },
      before: { note: row.internalNote },
      after: { note: next },
    });
  });
}

/** A person looked at the payments that came in after the order ran out and settled them: they stop being flagged. */
export async function resolveAttention(orderId: string, actor: Actor): Promise<void> {
  await db().transaction(async (tx) => {
    const row = await lockRow(tx, order, orderId, "order_not_found");
    const done = await tx
      .update(payment)
      .set({ providerData: sql`${payment.providerData} || '{"needsAttention": false}'::jsonb` })
      .where(and(eq(payment.orderId, orderId), needsAttention))
      .returning({ id: payment.id });
    if (done.length === 0) return;
    await recordChange(tx, actor, {
      action: "order.attention_resolve",
      entity: { type: "order", id: orderId, label: row.number },
      extra: { attention: { from: true, to: false } },
    });
  });
}

/**
 * Sends the confirmation (with the tickets) again, to the buyer or to `to` (they gave a wrong address). The mail log keeps
 * who did it and which mail it repeats. Returns the mail's log id.
 */
export async function resendConfirmation(orderId: string, actor: Actor, to?: string): Promise<string> {
  return db().transaction(async (tx: Tx) => {
    const row = await lockRow(tx, order, orderId, "order_not_found");
    if (row.status !== "confirmed") throw new DomainError("order_not_confirmed");
    const resentFromId = (await originalOrderMail(orderId, "orderConfirmed", tx)) ?? undefined;
    const logId = await mailConfirmation(tx, orderId, { to, sentByUserId: actor.userId, resentFromId });
    if (!logId) throw new DomainError("mail_unavailable");
    // The tickets went out again, maybe to another address: who did that belongs in the log.
    await recordChange(tx, actor, {
      action: "order.mail_resend",
      entity: { type: "order", id: orderId, label: row.number },
      extra: { recipient: { from: null, to: to ?? row.buyerEmail } },
    });
    return logId;
  });
}
