import { and, count, eq, inArray, notInArray, or, sql, sum } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import { db } from "@/db";
import { order, orderLine, payment, ticket } from "@/db/schema";
import { logger } from "@/server/logger";
import { providerById } from "@/modules/payments/registry";
import { passDatesOfTypes, passesOn } from "@/modules/events/places";
import { updatePerformance } from "@/modules/events/performances";
import { cancelOrder } from "./admin";

// Cancelling a performance (design doc 05 §7): its status changes, and the orders that have tickets for it are cancelled for
// those tickets, with a mail to each buyer. Paid money can go back through the payment provider in the same step. A pass
// stays valid for its other dates: it only goes with the last one.

const validTickets = and(eq(ticket.status, "valid"), eq(order.status, "confirmed"));

/** The passes for this performance: those with another date that goes on (`staying`), and those without (`ending`). */
async function passesOf(performanceId: string) {
  const ids = (await passesOn(db(), [performanceId])).map((p) => p.ticketTypeId);
  const dates = await passDatesOfTypes(db(), ids);
  const goesOn = (id: string) => dates.get(id)!.some((d) => d.performanceId !== performanceId && d.status === "scheduled");
  return { staying: ids.filter(goesOn), ending: ids.filter((id) => !goesOn(id)) };
}

/** Which tickets or order lines end with this performance. */
function endingWith(performanceId: string, passes: Awaited<ReturnType<typeof passesOf>>, of: typeof ticket | typeof orderLine) {
  const all = [...passes.staying, ...passes.ending];
  const own = and(eq(of.performanceId, performanceId), all.length ? notInArray(of.ticketTypeId, all) : undefined);
  return passes.ending.length ? or(own, inArray(of.ticketTypeId, passes.ending)) : own;
}

/** The orders still waiting for payment, with how many places each has: tickets are only made once an order is confirmed. */
const unpaidOrders = (performanceId: string, passes: Awaited<ReturnType<typeof passesOf>>) =>
  db()
    .select({ orderId: order.id, quantity: sum(orderLine.quantity).mapWith(Number) })
    .from(orderLine)
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(and(endingWith(performanceId, passes, orderLine), eq(orderLine.kind, "ticket"), eq(order.status, "pending_payment")))
    .groupBy(order.id);

export type CancelImpact = {
  /** Orders with at least one valid ticket for the performance, and those still waiting for payment. */
  orders: number;
  tickets: number;
  /** What those tickets cost, in confirmed orders: roughly what goes back. */
  paidCents: number;
  /** At least one of those orders was paid with a provider that Lidmaat can pay back through. */
  canRefundViaProvider: boolean;
  /** Passes that stay valid, for their other dates. */
  passes: number;
};

export async function cancelImpact(performanceId: string): Promise<CancelImpact> {
  const passes = await passesOf(performanceId);
  const unpaid = await unpaidOrders(performanceId, passes);
  const rows = await db()
    .select({
      orderId: order.id,
      quantity: orderLine.quantity,
      totalCents: orderLine.totalCents,
    })
    .from(ticket)
    .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(and(endingWith(performanceId, passes, ticket), validTickets));
  const [staying] = await db()
    .select({ n: count() })
    .from(ticket)
    .where(and(inArray(ticket.ticketTypeId, passes.staying), eq(ticket.status, "valid")));
  const paidProviders =
    rows.length === 0
      ? []
      : await db()
          .selectDistinct({ provider: payment.provider })
          .from(payment)
          .where(and(eq(payment.status, "paid"), inArray(payment.orderId, [...new Set(rows.map((r) => r.orderId))])));
  return {
    orders: new Set(rows.map((r) => r.orderId)).size + unpaid.length,
    tickets: rows.length + unpaid.reduce((n, o) => n + o.quantity, 0),
    paidCents: rows.reduce((sum, r) => sum + Math.round(r.totalCents / r.quantity), 0),
    canRefundViaProvider: paidProviders.some((p) => providerById(p.provider)?.refund != null),
    passes: staying!.n,
  };
}

export type CancelPerformanceResult = {
  /** Orders cancelled (wholly or for their tickets of this performance). */
  orders: number;
  /** Paid back already, still being paid back by the provider, and still due (a person pays it back). */
  refundedCents: number;
  pendingCents: number;
  dueCents: number;
  /** Orders that could not be cancelled: they stay as they were, a person looks at them. */
  failed: number;
};

/**
 * Cancels the performance and every order's valid tickets for it. With `refund` the money for them goes back through
 * the provider as far as it can; the rest is left due on the order page. One order failing does not stop the others.
 * Safe to run again: orders already cancelled are not found anymore, and a refund is only asked for what is still due.
 */
export async function cancelPerformance(
  performanceId: string,
  options: { refund: boolean },
  actor: Actor,
  now = new Date(),
): Promise<CancelPerformanceResult> {
  // First the status, so nobody can start a new order for it while the old ones are being cancelled.
  await updatePerformance(performanceId, { status: "cancelled" }, actor);

  const passes = await passesOf(performanceId);
  const result: CancelPerformanceResult = { orders: 0, refundedCents: 0, pendingCents: 0, dueCents: 0, failed: 0 };
  // Unpaid orders first: one that is paid in the meantime is confirmed by the time the tickets are read below.
  for (const { orderId } of await unpaidOrders(performanceId, passes)) {
    try {
      await cancelOrder(orderId, { onlyUnpaid: true, because: "performance_cancelled" }, actor, now);
      result.orders += 1;
    } catch (err) {
      // Paid or run out since it was read.
      if (err instanceof DomainError && err.code === "order_not_cancellable") continue;
      logger.error({ err, orderId, performanceId }, "cancelling an unpaid order of a cancelled performance failed");
      result.failed += 1;
    }
  }

  const tickets = await db()
    .select({ id: ticket.id, orderId: order.id })
    .from(ticket)
    .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(and(endingWith(performanceId, passes, ticket), validTickets));
  const byOrder = Map.groupBy(tickets, (t) => t.orderId);

  for (const [orderId, mine] of byOrder) {
    // All the order's valid tickets are for this performance: the whole order goes.
    const [{ n } = { n: 0 }] = await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(ticket)
      .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
      .where(and(eq(orderLine.orderId, orderId), eq(ticket.status, "valid")));
    const whole = n === mine.length;
    const input = {
      ...(whole ? {} : { ticketIds: mine.map((t) => t.id) }),
      because: "performance_cancelled" as const,
      ...(options.refund ? { refund: { amountCents: "all" as const, viaProvider: true, reason: null } } : {}),
    };
    try {
      let refunded;
      try {
        refunded = await cancelOrder(orderId, input, actor, now);
      } catch (err) {
        // Nothing more to pay back than what the provider can: cancel anyway, the rest stays due.
        if (!(err instanceof DomainError) || err.code !== "refund_too_high" || !input.refund) throw err;
        refunded = await cancelOrder(orderId, { ...input, refund: undefined }, actor, now);
      }
      result.orders += 1;
      if (refunded) {
        result.refundedCents += refunded.doneCents;
        result.pendingCents += refunded.pendingCents;
        result.dueCents += refunded.leftCents;
      }
    } catch (err) {
      // Not worth stopping for: the others still need to be cancelled. The caller reports how many failed.
      logger.error({ err, orderId, performanceId }, "cancelling an order of a cancelled performance failed");
      result.failed += 1;
    }
  }
  return result;
}
