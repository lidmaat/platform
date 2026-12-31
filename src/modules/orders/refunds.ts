import { createHash } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import { keptCents, refundableCents, refundableTotal, type RefundMode, refundNeedsAttention, type RefundStatus } from "@/core/payments";
import { db, lockRow, type Reader, type Tx } from "@/db";
import { order, orderLine, payment, refund, ticketType, user } from "@/db/schema";
import { recordChange } from "@/modules/audit";
import { configuredProvider } from "@/modules/payments/registry";
import { type ProviderRefund, ProviderRefusedError } from "@/modules/payments/types";
import { logger } from "@/server/logger";

// Paying money back (design doc 02 §2.10.1, design doc 03 §refund). Either a person pays back outside Lidmaat (the provider's
// portal, a bank transfer) and records it here, or Lidmaat asks the provider's API (refundViaProvider). How much can
// go back is decided here: what was paid, less what the order still keeps (the value of its valid tickets, see
// keptCents in src/core/payments.ts), less what went back or is still going back (a pending refund counts).

export type RefundView = {
  id: string;
  amountCents: number;
  /** `pending` while the provider is still paying it back, `failed` when it did not (then it counts for nothing). */
  status: RefundStatus;
  /** `api` when Lidmaat asked the provider to pay it back, `manual` when it was only recorded. */
  mode: RefundMode;
  /** Pending, and the provider has not answered about it for a while: a person settles it (settleRefundByHand). */
  needsAttention: boolean;
  reason: string | null;
  createdAt: Date;
  createdBy: string | null;
};

export type PaymentMoney = { refundedCents: number; refundableCents: number };

/** Per payment of the order (newest first): what went back and what still can; and what still can over all of them. */
export async function refundState(q: Reader, orderId: string): Promise<{ payments: Map<string, PaymentMoney>; refundableCents: number }> {
  const [theOrder] = await q.select({ status: order.status }).from(order).where(eq(order.id, orderId));
  // One after the other: `q` may be a transaction, which runs one query at a time.
  const payments = await q
    .select({ id: payment.id, status: payment.status, amountCents: payment.amountCents })
    .from(payment)
    .where(eq(payment.orderId, orderId))
    .orderBy(desc(payment.createdAt), desc(payment.id));
  const refunded = await q
    .select({ paymentId: refund.paymentId, cents: sql<number>`sum(${refund.amountCents})::int` })
    .from(refund)
    .innerJoin(payment, eq(payment.id, refund.paymentId))
    .where(and(eq(payment.orderId, orderId), ne(refund.status, "failed")))
    .groupBy(refund.paymentId);
  // The place of a ticket in its line is its place on the order page (getOrderDetail in admin.ts), which decides its price to the cent.
  const lines = await q
    .select({
      quantity: orderLine.quantity,
      totalCents: orderLine.totalCents,
      persons: sql<number>`case when ${orderLine.seatId} is null then coalesce(${ticketType.persons}, 1) else 1 end`,
      cancelled: sql<number[]>`array(
        select x.place from (
          select (row_number() over (order by t.created_at, t.id) - 1)::int as place, t.status from ticket t where t.order_line_id = ${orderLine.id}
          union all
          select (row_number() over (order by i.id) - 1)::int, i.status from extra_item i where i.order_line_id = ${orderLine.id}
        ) x where x.status = 'cancelled')`,
    })
    .from(orderLine)
    .leftJoin(ticketType, eq(ticketType.id, orderLine.ticketTypeId))
    .where(eq(orderLine.orderId, orderId));
  const refundedOf = new Map(refunded.map((r) => [r.paymentId, r.cents]));
  const orderMoney = {
    keptCents: keptCents(theOrder?.status === "confirmed", lines),
    paidCents: payments.filter((p) => p.status === "paid").reduce((sum, p) => sum + p.amountCents, 0),
    refundedCents: refunded.reduce((sum, r) => sum + r.cents, 0),
  };
  const money = new Map(
    payments.map((p) => {
      const refundedCents = refundedOf.get(p.id) ?? 0;
      return [p.id, { refundedCents, refundableCents: refundableCents({ ...p, refundedCents }, orderMoney) }];
    }),
  );
  const perPayment = [...money.values()].map((m) => m.refundableCents);
  return { payments: money, refundableCents: refundableTotal(perPayment, orderMoney) };
}

/** The refunds of the given payments, oldest first, with who recorded them. */
export async function listRefunds(paymentIds: string[], now = new Date()): Promise<Map<string, RefundView[]>> {
  if (paymentIds.length === 0) return new Map();
  const rows = await db()
    .select({
      id: refund.id,
      paymentId: refund.paymentId,
      amountCents: refund.amountCents,
      status: refund.status,
      mode: refund.mode,
      checkedAt: refund.checkedAt,
      reason: refund.reason,
      createdAt: refund.createdAt,
      createdBy: user.name,
    })
    .from(refund)
    .leftJoin(user, eq(user.id, refund.createdByUserId))
    .where(inArray(refund.paymentId, paymentIds))
    .orderBy(asc(refund.createdAt), asc(refund.id));
  const byPayment = new Map<string, RefundView[]>();
  for (const { paymentId, checkedAt, ...view } of rows) {
    const needsAttention = refundNeedsAttention({ ...view, checkedAt }, now);
    byPayment.set(paymentId, [...(byPayment.get(paymentId) ?? []), { ...view, needsAttention }]);
  }
  return byPayment;
}

export type RefundInput = {
  /** The payment the money went back from; left out: spread over the paid payments, newest first. */
  paymentId?: string;
  amountCents: number;
  reason?: string | null;
  /** Random, the same when a request is sent again: its refund is made once (needs `paymentId`). */
  requestId?: string;
  /** `api` when the provider moved the money (refundViaProvider); the default `manual` records a pay-back done elsewhere. */
  mode?: RefundMode;
  /** `pending` while a provider is still asked (refundViaProvider); the default `done` is money that went back. */
  status?: RefundStatus;
};

/** The id of the refund a request makes: a UUID that follows from the order and the request. */
function requestedRefundId(orderId: string, requestId: string): string {
  const h = createHash("sha256").update(`${orderId}:${requestId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The refund an earlier try of this request made (the order locked), if any. Throws when the provider refused it. */
async function refundedBefore(tx: Tx, orderId: string, requestId: string | undefined): Promise<ProviderRefundResult | null> {
  if (!requestId) return null;
  const [made] = await tx
    .select({ id: refund.id, status: refund.status })
    .from(refund)
    .where(eq(refund.id, requestedRefundId(orderId, requestId)));
  if (!made) return null;
  if (made.status === "failed") throw new DomainError("payment_provider_error");
  return { id: made.id, status: made.status };
}

/**
 * Records, in the caller's transaction (the order locked), that money went back to the buyer. Throws refund_too_high
 * with the most that can go back. A payment of which all that was due went back stops being flagged. Returns the new rows.
 * A `pending` refund already counts against what can go back, so a second request cannot pay the same money twice.
 */
export async function addRefund(tx: Tx, orderId: string, input: RefundInput, actor: Actor): Promise<string[]> {
  const payments = await tx
    .select({ id: payment.id, amountCents: payment.amountCents })
    .from(payment)
    .where(eq(payment.orderId, orderId))
    .for("update");
  if (input.paymentId && !payments.some((p) => p.id === input.paymentId)) throw new DomainError("payment_not_found");

  const state = await refundState(tx, orderId);
  const candidates = [...state.payments].filter(([id]) => !input.paymentId || id === input.paymentId);
  const most = input.paymentId ? candidates[0]![1].refundableCents : state.refundableCents;
  if (input.amountCents > most) throw new DomainError("refund_too_high", [{ path: "amountCents", message: String(most) }]);

  const reason = input.reason?.trim() || null;
  const ids: string[] = [];
  let left = input.amountCents;
  for (const [paymentId, s] of candidates) {
    const amountCents = Math.min(left, s.refundableCents);
    if (amountCents <= 0) continue;
    left -= amountCents;
    const [created] = await tx
      .insert(refund)
      .values({
        ...(input.requestId ? { id: requestedRefundId(orderId, input.requestId) } : {}),
        paymentId,
        amountCents,
        reason,
        status: input.status ?? "done",
        mode: input.mode ?? "manual",
        createdByUserId: actor.userId,
      })
      .returning({ id: refund.id });
    ids.push(created!.id);
    if ((input.status ?? "done") === "done") await clearAttentionWhenPaidBack(tx, orderId, paymentId);
  }
  const [theOrder] = await tx.select({ number: order.number }).from(order).where(eq(order.id, orderId));
  await recordChange(tx, actor, {
    action: "order.refund",
    entity: { type: "order", id: orderId, label: theOrder?.number ?? null },
    after: { amountCents: input.amountCents, reason, ...(input.mode === "api" ? { viaProvider: true } : {}) },
  });
  return ids;
}

/** Flags payments for a person: money the buyer was promised did not go back. */
async function flagPayments(q: Tx | ReturnType<typeof db>, paymentIds: string[]): Promise<void> {
  if (paymentIds.length === 0) return;
  await q
    .update(payment)
    .set({ providerData: sql`${payment.providerData} || '{"needsAttention": true}'::jsonb` })
    .where(inArray(payment.id, paymentIds));
}

/** A payment of which all that was due went back (nothing pending) stops being flagged. */
async function clearAttentionWhenPaidBack(tx: Tx, orderId: string, paymentId: string): Promise<void> {
  if ((await refundState(tx, orderId)).payments.get(paymentId)!.refundableCents > 0) return;
  await tx
    .update(payment)
    .set({ providerData: sql`${payment.providerData} || '{"needsAttention": false}'::jsonb` })
    .where(
      and(
        eq(payment.id, paymentId),
        sql`${payment.providerData}->>'needsAttention' = 'true'`,
        sql`not exists (select 1 from refund r where r.payment_id = ${paymentId} and r.status = 'pending')`,
      ),
    );
}

/** Records that money of a paid payment went back to the buyer (paid back by a person, outside Lidmaat). */
export async function recordRefund(orderId: string, input: RefundInput & { paymentId: string }, actor: Actor): Promise<string> {
  return db().transaction(async (tx) => {
    await lockRow(tx, order, orderId, "order_not_found");
    const before = await refundedBefore(tx, orderId, input.requestId);
    if (before) return before.id;
    const [id] = await addRefund(tx, orderId, input, actor);
    return id!;
  });
}

export type ProviderRefundResult = {
  id: string;
  /** `done` the money went back; `pending` the provider is still busy or did not answer (the reconcile job settles it). */
  status: Exclude<RefundStatus, "failed">;
};

/** A refund that is written down (`pending`), and what is needed to ask the provider for it. */
type ReservedRefund = { id: string; orderId: string; paymentId: string; amountCents: number; ask: () => Promise<ProviderRefund> };

/**
 * Step 1 of paying back through a provider: writes down a `pending` refund in the caller's transaction (the order locked).
 * Null when this payment's provider cannot pay back through Lidmaat: then the money stays due.
 */
async function reserveRefund(
  tx: Tx,
  orderId: string,
  input: Omit<RefundInput, "mode" | "status"> & { paymentId: string },
  actor: Actor,
): Promise<ReservedRefund | null> {
  const { paymentId, amountCents } = input;
  const [p] = await tx
    .select({
      provider: payment.provider,
      providerPaymentId: payment.providerPaymentId,
      providerData: payment.providerData,
    })
    .from(payment)
    .where(and(eq(payment.id, paymentId), eq(payment.orderId, orderId)));
  if (!p) throw new DomainError("payment_not_found");
  const configured = await configuredProvider(p.provider, {}, tx);
  const { providerPaymentId } = p;
  if (!configured?.provider.refund || !providerPaymentId) return null;
  const { provider, ctx } = configured;
  const [id] = await addRefund(tx, orderId, { ...input, mode: "api", status: "pending" }, actor);
  const refundId = id!;
  const ask = () => provider.refund!(ctx, { refundId, providerPaymentId, amountCents, data: p.providerData });
  return { id: refundId, orderId, paymentId, amountCents, ask };
}

/** Steps 2 and 3: asks the provider and writes its answer down. `failed`: it refused, nothing went back. */
async function askForRefund(
  { id: refundId, orderId, paymentId, ask }: ReservedRefund,
  options: { flagFailure?: boolean } = {},
): Promise<RefundStatus> {
  let answer: ProviderRefund;
  try {
    answer = await ask();
  } catch (err) {
    if (err instanceof ProviderRefusedError) {
      logger.warn({ err, paymentId, orderId, refundId }, "the payment provider refused the refund");
      return settleRefund(refundId, { state: "failed", providerRefundId: null }, options);
    }
    // The money may or may not have gone: the refund stays pending (and reserved) until the reconcile job knows.
    logger.error({ err, paymentId, orderId, refundId }, "no answer from the provider about a refund");
    return "pending";
  }
  // `failed` also after it was accepted (Stripe can turn a refund down later): nothing went back.
  return settleRefund(refundId, answer, options);
}

/**
 * Pays money back through the payment provider's own API, in three steps, so that money never moves twice and never
 * moves unrecorded (the same road as startPayment):
 *
 * 1. Under the order's lock, the amount is checked and a `pending` refund is written down. It counts against what can
 *    go back at once: a second click, or a colleague at the same time, gets `refund_too_high`.
 * 2. The provider is asked outside any transaction, with our refund's id as idempotency key.
 * 3. Its answer is written down. A definitive refusal makes the refund `failed` (`payment_provider_error`); no answer
 *    (a time-out, a crash before this step) leaves it `pending` for reconcileRefunds, which finds out what happened.
 */
export async function refundViaProvider(
  orderId: string,
  input: Omit<RefundInput, "mode" | "status"> & { paymentId: string },
  actor: Actor,
): Promise<ProviderRefundResult> {
  const { before, reserved } = await db().transaction(async (tx) => {
    await lockRow(tx, order, orderId, "order_not_found");
    const before = await refundedBefore(tx, orderId, input.requestId);
    return { before, reserved: before ? null : await reserveRefund(tx, orderId, input, actor) };
  });
  if (before) return before;
  if (!reserved) throw new DomainError("payment_provider_error");
  const status = await askForRefund(reserved);
  if (status === "failed") throw new DomainError("payment_provider_error");
  return { id: reserved.id, status };
}

export type OrderRefundResult = {
  /** Paid back at once. */ doneCents: number;
  /** The provider is still busy: Lidmaat checks it until it is `done` or `failed`. */ pendingCents: number;
  /** Not paid back: the provider refused, or this payment's provider cannot pay back through Lidmaat. Still due. */ leftCents: number;
};

/**
 * Writes down, in the transaction that cancelled tickets or the order, what goes back through the providers of its
 * payments (newest first, `amountCents` or everything that can go back): when the process stops after it, the reconcile job
 * still finds what was promised. What no provider can pay back is flagged for a person. Pass the result to
 * payReservedRefunds once the transaction is committed.
 */
export async function reserveOrderRefund(
  tx: Tx,
  orderId: string,
  amountCents: number | "all",
  reason: string | null,
  actor: Actor,
): Promise<{ amountCents: number; refunds: ReservedRefund[] }> {
  const state = await refundState(tx, orderId);
  const most = state.refundableCents;
  const total = amountCents === "all" ? most : amountCents;
  if (total > most) throw new DomainError("refund_too_high", [{ path: "amountCents", message: String(most) }]);
  const refunds: ReservedRefund[] = [];
  const byHand: string[] = [];
  let left = total;
  for (const [paymentId, money] of state.payments) {
    const cents = Math.min(left, money.refundableCents);
    if (cents <= 0) continue;
    const reserved = await reserveRefund(tx, orderId, { paymentId, amountCents: cents, reason }, actor);
    // A provider that cannot pay this one back: the rest of the money may still be on another payment.
    if (!reserved) {
      byHand.push(paymentId);
      continue;
    }
    refunds.push(reserved);
    left -= cents;
  }
  if (left > 0) await flagPayments(tx, byHand);
  return { amountCents: total, refunds };
}

/**
 * Asks the providers for refunds that were written down. What a provider does not pay back stays due: the order page
 * shows it, flagged, and a person settles it.
 */
export async function payReservedRefunds(reserved: { amountCents: number; refunds: ReservedRefund[] }): Promise<OrderRefundResult> {
  const result: OrderRefundResult = { doneCents: 0, pendingCents: 0, leftCents: reserved.amountCents };
  for (const r of reserved.refunds) {
    const status = await askForRefund(r, { flagFailure: true });
    if (status === "failed") continue;
    result.leftCents -= r.amountCents;
    if (status === "done") result.doneCents += r.amountCents;
    else result.pendingCents += r.amountCents;
  }
  return result;
}

/**
 * Writes down what the provider says about a pending refund, under the order's lock, and when it said so (`checkedAt`:
 * a refund the provider keeps answering about never needs a person). A refund that is no longer pending is left as it
 * is (the request, the reconcile job and a person may all answer). Returns its status afterwards.
 */
async function settleRefund(
  refundId: string,
  answer: { state: RefundStatus; providerRefundId: string | null },
  {
    now = new Date(),
    from = "pending",
    flagFailure = false,
  }: {
    now?: Date;
    /** The status it was read with. */
    from?: "pending" | "done";
    /** Nobody who can act on it sees the answer: a refund that failed is flagged on the order. */
    flagFailure?: boolean;
  } = {},
): Promise<RefundStatus> {
  return db().transaction(async (tx) => {
    const [ref] = await tx
      .select({ orderId: payment.orderId })
      .from(refund)
      .innerJoin(payment, eq(payment.id, refund.paymentId))
      .where(eq(refund.id, refundId));
    if (!ref) throw new Error(`refund ${refundId} is gone`);
    // The order first, as everywhere else (addRefund, applyState).
    await lockRow(tx, order, ref.orderId, "order_not_found");
    const row = await lockRow(tx, refund, refundId, "order_not_found");
    if (row.status !== from) return row.status;
    await tx
      .update(refund)
      .set({ status: answer.state, providerRefundId: answer.providerRefundId ?? row.providerRefundId, checkedAt: now })
      .where(eq(refund.id, refundId));
    if (answer.state === "done") await clearAttentionWhenPaidBack(tx, ref.orderId, row.paymentId);
    if (answer.state === "failed" && flagFailure) await flagPayments(tx, [row.paymentId]);
    return answer.state;
  });
}

/**
 * A person settles a refund the provider cannot be asked about (refundNeedsAttention: the account was removed, the key
 * belongs to another account): they looked in the provider's own dashboard. `done` the money went back there; `failed`
 * it did not, and the amount can go back again. Only such a refund: one the reconcile job can still settle is left to
 * it, so a person never contradicts the provider. Recorded in the audit log.
 */
export async function settleRefundByHand(
  orderId: string,
  refundId: string,
  outcome: Exclude<RefundStatus, "pending">,
  actor: Actor,
  now = new Date(),
): Promise<void> {
  await db().transaction(async (tx) => {
    const theOrder = await lockRow(tx, order, orderId, "order_not_found");
    const [row] = await tx
      .select({
        id: refund.id,
        paymentId: refund.paymentId,
        amountCents: refund.amountCents,
        status: refund.status,
        mode: refund.mode,
        createdAt: refund.createdAt,
        checkedAt: refund.checkedAt,
      })
      .from(refund)
      .innerJoin(payment, eq(payment.id, refund.paymentId))
      .where(and(eq(refund.id, refundId), eq(payment.orderId, orderId)))
      .for("update", { of: refund });
    if (!row) throw new DomainError("refund_not_found");
    if (!refundNeedsAttention(row, now)) throw new DomainError("refund_not_stuck");
    await tx.update(refund).set({ status: outcome }).where(eq(refund.id, refundId));
    if (outcome === "done") await clearAttentionWhenPaidBack(tx, orderId, row.paymentId);
    await recordChange(tx, actor, {
      action: "order.refund_settle",
      entity: { type: "order", id: orderId, label: theOrder.number },
      before: { refundId, status: "pending" },
      after: { refundId, status: outcome, amountCents: row.amountCents },
    });
  });
}

/** A pending refund younger than this is left alone: the request that made it may still be waiting for the provider. */
const REFUND_SETTLE_AFTER_MS = 2 * 60 * 1000;
/** Pending refunds looked at per run of the reconcile job. */
const REFUND_RECONCILE_BATCH = 100;

/**
 * Settles refunds that stayed `pending` (design doc 02 §2.10.1): the provider did not answer, the process stopped between
 * asking and writing down, or the provider is still paying back. Asks the provider what became of each, and never
 * pays back itself: a refund the provider never made becomes `failed` (it can be done again). In random order, so more
 * refunds that cannot be checked than fit in one run never keep the others waiting for good.
 */
export async function reconcileRefunds(now = new Date()): Promise<{ checked: number; failed: number }> {
  const rows = await db()
    .select({
      id: refund.id,
      providerRefundId: refund.providerRefundId,
      provider: payment.provider,
      providerPaymentId: payment.providerPaymentId,
    })
    .from(refund)
    .innerJoin(payment, eq(payment.id, refund.paymentId))
    .where(
      and(eq(refund.status, "pending"), eq(refund.mode, "api"), lt(refund.createdAt, new Date(now.getTime() - REFUND_SETTLE_AFTER_MS))),
    )
    .orderBy(sql`random()`)
    .limit(REFUND_RECONCILE_BATCH);

  let checked = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      const configured = await configuredProvider(r.provider);
      let answer: { state: RefundStatus; providerRefundId: string | null } | null = null;
      if (!configured) {
        // The account was removed: nobody can ask. Counted as failed below and logged.
      } else if (r.providerRefundId && configured.provider.getRefund) {
        answer = await configured.provider.getRefund(configured.ctx, r.providerRefundId);
      } else if (!r.providerRefundId && configured.provider.findRefund && r.providerPaymentId) {
        // Never written down: did the provider make it? Not found means it never happened.
        answer = (await configured.provider.findRefund(configured.ctx, { refundId: r.id, providerPaymentId: r.providerPaymentId })) ?? {
          state: "failed",
          providerRefundId: null,
        };
      }
      if (!answer) {
        failed++;
        logger.error({ refundId: r.id, provider: r.provider }, "a pending refund cannot be checked with its provider");
        continue;
      }
      await settleRefund(r.id, answer, { now, flagFailure: true });
      checked++;
    } catch (err) {
      failed++;
      logger.warn({ err, refundId: r.id, provider: r.provider }, "checking a pending refund failed; trying again later");
    }
  }
  await recheckDoneRefunds(now);
  return { checked, failed };
}

/** A bank can send a refund back weeks after the provider called it done (Stripe: up to 30 days). */
const REFUND_RECHECK_DAYS = 30;
const REFUND_RECHECK_EVERY_MS = 24 * 3600_000;
const REFUND_RECHECK_BATCH = 10;

/** Asks once a day whether money that went back stayed there; when it did not, it is due again and the order is flagged. */
async function recheckDoneRefunds(now: Date): Promise<void> {
  const before = (ms: number) => new Date(now.getTime() - ms);
  const rows = await db()
    .select({ id: refund.id, providerRefundId: refund.providerRefundId, provider: payment.provider })
    .from(refund)
    .innerJoin(payment, eq(payment.id, refund.paymentId))
    .where(
      and(
        eq(refund.status, "done"),
        eq(refund.mode, "api"),
        isNotNull(refund.providerRefundId),
        gt(refund.createdAt, before(REFUND_RECHECK_DAYS * 24 * 3600_000)),
        lt(refund.checkedAt, before(REFUND_RECHECK_EVERY_MS)),
      ),
    )
    .orderBy(asc(refund.checkedAt))
    .limit(REFUND_RECHECK_BATCH);
  for (const r of rows) {
    // Also when it cannot be asked: tomorrow is soon enough.
    await db().update(refund).set({ checkedAt: now }).where(eq(refund.id, r.id));
    try {
      const configured = await configuredProvider(r.provider);
      const answer = await configured?.provider.getRefund?.(configured.ctx, r.providerRefundId!);
      if (answer?.state === "failed") await settleRefund(r.id, answer, { now, from: "done", flagFailure: true });
    } catch (err) {
      logger.warn({ err, refundId: r.id, provider: r.provider }, "checking a paid refund again failed");
    }
  }
}
