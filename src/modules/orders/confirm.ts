import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { type SeatStatus } from "@/core/events";
import { type Tx } from "@/db";
import { resolveText } from "@/core/text";
import { event, order, orderLine, performance, performanceSeat, seat, subscription, ticket, ticketType } from "@/db/schema";
import { logger } from "@/server/logger";
import { unsealOrNull } from "@/server/seal";
import { queueEmail } from "@/modules/mail/send";
import { announceSeatChanges } from "@/modules/events/live-seats";
import { lockSeats } from "@/modules/events/locks";
import { passDatesOfTypes } from "@/modules/events/places";
import { makeExtraItems } from "./extras";
import { announceOrder, newTicketCode, ORDER_TOKEN_PURPOSE } from "./shared";

/**
 * Whether an order waiting for payment still holds what was paid for. Once its time is over, its seats may be taken
 * by another buyer or the box office (they drop its lines too), even though the payment can still come in. Checks that
 * every seat is still its own (locked, so it stays that way), that its lines still add up to `paidCents` and that none
 * of its performances was cancelled (of a pass: not all of them). Its free
 * places need no check: they count as sold for as long as the order waits (`placesTaken`). The caller holds the
 * order's lock.
 */
export async function stillHeld(tx: Tx, orderId: string, paidCents: number): Promise<boolean> {
  const lines = await tx
    .select({
      seatId: orderLine.seatId,
      performanceId: orderLine.performanceId,
      ticketTypeId: orderLine.ticketTypeId,
      totalCents: orderLine.totalCents,
    })
    .from(orderLine)
    .where(eq(orderLine.orderId, orderId));
  if (lines.reduce((sum, l) => sum + l.totalCents, 0) !== paidCents) return false;
  // A performance cancelled meanwhile: nothing to hand out for it (no new payment, money that still comes in is flagged).
  const passes = await passDatesOfTypes(
    tx,
    lines.map((l) => l.ticketTypeId),
  );
  if ([...passes.values()].some((dates) => dates.every((d) => d.status === "cancelled"))) return false;
  const performanceIds = [
    ...new Set(lines.flatMap((l) => (l.performanceId && !passes.has(l.ticketTypeId ?? "") ? [l.performanceId] : []))),
  ];
  if (performanceIds.length > 0) {
    const [cancelled] = await tx
      .select({ id: performance.id })
      .from(performance)
      .where(and(inArray(performance.id, performanceIds), eq(performance.status, "cancelled")))
      .limit(1);
    if (cancelled) return false;
  }
  const wanted = lines.flatMap((l) => (l.seatId ? [`${l.performanceId}/${l.seatId}`] : []));
  if (wanted.length === 0) return true;
  // The seats that are still its own. One another request is taking right now is waited for, and then no longer matches.
  const mine = await lockSeats(tx, and(eq(performanceSeat.orderId, orderId), eq(performanceSeat.status, "held")));
  const held = new Set(mine.map((s) => `${s.performanceId}/${s.seatId}`));
  return wanted.every((key) => held.has(key));
}

/**
 * An order is paid for (or there was nothing to pay): it is confirmed, its seats are sold and its
 * tickets are made, in the caller's transaction. The order row must be locked by the caller, and it
 * must be waiting for payment: nothing is made twice.
 */
export async function confirmOrder(tx: Tx, orderId: string, now: Date): Promise<void> {
  const lines = await tx
    .select({ line: orderLine, seatKey: seat.seatKey, persons: ticketType.persons })
    .from(orderLine)
    .innerJoin(ticketType, eq(ticketType.id, orderLine.ticketTypeId))
    .leftJoin(seat, eq(seat.id, orderLine.seatId))
    .where(and(eq(orderLine.orderId, orderId), eq(orderLine.kind, "ticket")))
    .orderBy(asc(orderLine.createdAt), asc(orderLine.id));

  await tx.update(order).set({ status: "confirmed", confirmedAt: now }).where(eq(order.id, orderId));

  const tickets = lines.flatMap(({ line, persons }) => {
    // Without seats every so many tickets of the line are a family; seats know theirs already.
    const families = line.seatId || persons === 1 ? [] : Array.from({ length: line.quantity / persons }, () => randomUUID());
    return Array.from({ length: line.quantity }, (_, i) => ({
      orderLineId: line.id,
      performanceId: line.performanceId!,
      ticketTypeId: line.ticketTypeId!,
      seatId: line.seatId,
      attendeeName: line.attendeeNames[i] || null,
      familyId: line.familyId ?? families[Math.floor(i / persons)] ?? null,
      code: newTicketCode(),
    }));
  });
  if (tickets.length > 0) await tx.insert(ticket).values(tickets);
  await makeExtraItems(tx, orderId);

  const heldSeats = and(eq(performanceSeat.orderId, orderId), eq(performanceSeat.status, "held"));
  await lockSeats(tx, heldSeats);
  await tx
    .update(performanceSeat)
    .set({ status: "sold" satisfies SeatStatus, holdExpiresAt: null, blockReason: null })
    .where(heldSeats);
  const byPerformance = Map.groupBy(
    lines.filter((l) => l.seatKey),
    (l) => l.line.performanceId!,
  );
  for (const [performanceId, seats] of [...byPerformance].sort(([a], [b]) => a.localeCompare(b))) {
    await announceSeatChanges(tx, performanceId, Object.fromEntries(seats.map((l) => [l.seatKey!, "sold" as const])), now);
  }
  await announceOrder(tx, orderId, "confirmed");
  await mailConfirmation(tx, orderId);
}

/**
 * The confirmation mail, queued with the confirmation: there is never one without the other. Staff can send it
 * again (`again`: who, and the mail it repeats), to `to` when the buyer gave a wrong address.
 */
export async function mailConfirmation(
  tx: Tx,
  orderId: string,
  again?: { to?: string; sentByUserId: string | null; resentFromId?: string },
): Promise<string | null> {
  const [row] = await tx.select().from(order).where(eq(order.id, orderId));
  if (!row?.buyerEmail || !row.buyerFirstName || !row.number) return null;
  if (!row.accessTokenSealed) {
    // Orders from before the secret was kept sealed (only in development): the page still has the tickets.
    logger.warn({ orderId }, "no confirmation mail: the order's secret was not kept");
    return null;
  }
  // Unreadable after a new BETTER_AUTH_SECRET: no mail (logged), but the confirmation it is part of goes on.
  const token = unsealOrNull(row.accessTokenSealed, ORDER_TOKEN_PURPOSE) as string | null;
  if (!token) return null;
  const [first] = await tx
    .select({ title: event.title, subscription: subscription.name })
    .from(orderLine)
    .innerJoin(performance, eq(performance.id, orderLine.performanceId))
    .innerJoin(event, eq(event.id, performance.eventId))
    .leftJoin(ticketType, eq(ticketType.id, orderLine.ticketTypeId))
    .leftJoin(subscription, eq(subscription.id, ticketType.subscriptionId))
    .where(and(eq(orderLine.orderId, orderId), eq(orderLine.kind, "ticket")))
    .orderBy(asc(orderLine.createdAt), asc(orderLine.id))
    .limit(1);
  return queueEmail(
    {
      to: again?.to ?? row.buyerEmail,
      template: "orderConfirmed",
      orderId,
      sentByUserId: again?.sentByUserId,
      resentFromId: again?.resentFromId,
      locale: row.locale,
      data: {
        firstName: row.buyerFirstName,
        number: row.number,
        eventTitle: first ? resolveText(first.subscription ?? first.title, row.locale, row.locale) : "",
        token,
      },
    },
    tx,
  );
}
