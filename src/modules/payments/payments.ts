import { and, arrayContains, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { CURRENCY } from "@/core/money";
import { holdExpired } from "@/core/orders";
import { PAYMENT_GRACE_MS, paymentLive, type PaymentStatus, type ProviderPaymentState } from "@/core/payments";
import { db, one, type Tx } from "@/db";
import { order, payment, performanceSeat, role, staff, user, webhookEvent } from "@/db/schema";
import { queueEmail } from "@/modules/mail/send";
import { confirmOrder, stillHeld } from "@/modules/orders/confirm";
import { announceOrder } from "@/modules/orders/live";
import { hashToken } from "@/modules/orders/token";
import { getOrganization } from "@/modules/organization";
import { logger } from "@/server/logger";
import { configuredProvider, defaultProvider, webhookUrl } from "./registry";
import type { ProviderStatus } from "./types";

// Paying an order (design doc 02 §2.10, design doc 05 §3 step 7). The provider says what became of a payment,
// but only after we asked it again; the money decides, never the order of the messages. A payment
// that is paid is never undone, and what a message does twice it does once.

export type StartedPayment = {
  status: PaymentStatus;
  checkoutUrl: string | null;
  qrPayload: string | null;
  expiresAt: Date | null;
};

const started = (p: typeof payment.$inferSelect): StartedPayment => ({
  status: p.status,
  checkoutUrl: p.checkoutUrl,
  qrPayload: p.qrPayload,
  expiresAt: p.expiresAt,
});

/**
 * How long a payment may be `open` (we asked the provider, it has not answered yet) before it counts as
 * abandoned; longer than a provider's own timeout. A second click waits this long for the first one.
 */
export const START_WAIT_MS = 20_000;
const START_POLL_MS = 200;

/**
 * Starts a payment for the order with this secret, or hands back the one that is still open.
 * The provider is asked outside any transaction, so a slow provider holds no lock and no database
 * connection: the payment is first written down `open`, then asked for, then made `pending`. A
 * second click while the first is still being asked waits for that one, so a buyer who clicks twice
 * gets one payment. While a payment is open the order keeps its seats until the payment runs out
 * plus a short grace (design doc 05 §10: a buyer in the banking app does not lose their seats, and a message
 * still on its way is waited for).
 *
 * A pending payment whose time is over per our clock is not replaced blindly: the provider is asked
 * what became of it first (a webhook may have been missed). Only when the provider has definitively
 * ended it, and its grace has passed, may a new payment start; while it is still busy or unreachable
 * the buyer is told the payment is being checked (`payment_being_checked`).
 */
export async function startPayment(token: string, returnUrl: (token: string) => string, now = new Date()): Promise<StartedPayment> {
  const configured = await defaultProvider();
  if (!configured) throw new DomainError("payments_unavailable");
  const { provider, ctx } = configured;

  const begun = await db().transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(order)
      .where(eq(order.accessTokenHash, hashToken(token)))
      .for("update");
    if (!row || row.status === "cart") throw new DomainError("order_not_found");
    if (row.status !== "pending_payment") throw new DomainError("order_not_payable");

    let live = (
      await tx
        .select()
        .from(payment)
        .where(and(eq(payment.orderId, row.id), inArray(payment.status, ["open", "pending"])))
        .orderBy(desc(payment.createdAt))
        .limit(1)
    )[0];
    if (live?.status === "pending" && live.expiresAt && live.expiresAt > now) return { kind: "ready" as const, payment: started(live) };
    if (live?.status === "open" || (live?.status === "pending" && !live.providerPaymentId)) {
      if (live.status === "open" && now.getTime() - live.createdAt.getTime() < START_WAIT_MS)
        return { kind: "wait" as const, paymentId: live.id };
      // Asked for long ago and never answered (a crash, or the answer could not be written down): the
      // buyer never got its link, so it can not be paid.
      await tx.update(payment).set({ status: "failed" }).where(eq(payment.id, live.id));
      live = undefined;
    }
    if (holdExpired(row.expiresAt, now)) throw new DomainError("order_not_payable");
    // Pending, but its time is over per our clock: ask the provider first (below, outside the transaction).
    if (live?.status === "pending") return { kind: "check" as const, live, theOrder: row };

    const created = one(
      await tx.insert(payment).values({ orderId: row.id, provider: provider.id, amountCents: row.totalCents }).returning(),
    );
    return { kind: "ask" as const, created, theOrder: row };
  });
  if (begun.kind === "ready") return begun.payment;
  if (begun.kind === "wait") return waitForStart(begun.paymentId);

  let toAsk: Extract<typeof begun, { kind: "ask" }>;
  if (begun.kind === "check") {
    // What became of the old payment? Asked outside any transaction. `null`: unknown or unreachable.
    let state: ProviderPaymentState | null = null;
    if (begun.live.providerPaymentId) {
      try {
        state = await refreshPayment(begun.live.provider, begun.live.providerPaymentId, now);
      } catch (err) {
        logger.warn({ err, paymentId: begun.live.id }, "could not ask the provider about the previous payment");
      }
    }
    // Re-check under the order's lock: two clicks at once must not start two payments.
    const next = await db().transaction(async (tx) => {
      const [row] = await tx.select().from(order).where(eq(order.id, begun.theOrder.id)).for("update");
      if (!row) throw new DomainError("order_not_found");
      const [mine] = await tx.select().from(payment).where(eq(payment.id, begun.live.id)).for("update");
      // The provider says it is paid: processed, the buyer does not pay again.
      if (mine?.status === "paid") return { kind: "ready" as const, payment: started(mine) };
      if (row.status !== "pending_payment") throw new DomainError("order_not_payable");
      // Another request may have started a new payment meanwhile.
      const [current] = await tx
        .select()
        .from(payment)
        .where(and(eq(payment.orderId, row.id), inArray(payment.status, ["open", "pending"])))
        .orderBy(desc(payment.createdAt))
        .limit(1);
      if (current && current.id !== begun.live.id) {
        if (current.status === "open") {
          if (now.getTime() - current.createdAt.getTime() < START_WAIT_MS) return { kind: "wait" as const, paymentId: current.id };
          await tx.update(payment).set({ status: "failed" }).where(eq(payment.id, current.id));
        } else if (current.expiresAt && current.expiresAt > now) {
          return { kind: "ready" as const, payment: started(current) };
        }
      }
      if (holdExpired(row.expiresAt, now)) throw new DomainError("order_not_payable");
      // The old payment is still not settled with the provider (still pending there, or unreachable), or its
      // grace is still running: no new payment, the buyer is told it is being checked.
      const inGrace = begun.live.expiresAt !== null && now.getTime() < begun.live.expiresAt.getTime() + PAYMENT_GRACE_MS;
      if (inGrace || (mine?.status === "pending" && (state === null || state === "pending")))
        throw new DomainError("payment_being_checked");

      const created = one(
        await tx.insert(payment).values({ orderId: row.id, provider: provider.id, amountCents: row.totalCents }).returning(),
      );
      return { kind: "ask" as const, created, theOrder: row };
    });
    if (next.kind === "ready") return next.payment;
    if (next.kind === "wait") return waitForStart(next.paymentId);
    toAsk = next;
  } else {
    toAsk = begun;
  }

  const { created, theOrder } = toAsk;
  let result;
  try {
    result = await provider.createPayment(ctx, {
      paymentId: created.id,
      amountCents: theOrder.totalCents,
      description: theOrder.number ?? "",
      locale: theOrder.locale,
      returnUrl: returnUrl(token),
      callbackUrl: webhookUrl(provider.id),
      now,
    });
  } catch (err) {
    logger.error({ err, provider: provider.id, orderId: theOrder.id }, "the payment provider refused to start a payment");
    await db()
      .update(payment)
      .set({ status: "failed" })
      .where(and(eq(payment.id, created.id), eq(payment.status, "open")));
    throw new DomainError("payment_provider_error");
  }

  const ready = await db().transaction(async (tx) => {
    // The order first, then the payment: the same order as everywhere else.
    const [row] = await tx.select().from(order).where(eq(order.id, theOrder.id)).for("update");
    const [mine] = await tx.select().from(payment).where(eq(payment.id, created.id)).for("update");
    if (row?.status !== "pending_payment" || mine?.status !== "open") {
      // The order ran out (or was cancelled) while the provider was asked. The provider's payment is
      // never shown to the buyer, so it can not be paid; it runs out on the provider's side.
      logger.warn({ orderId: theOrder.id, paymentId: created.id }, "the order ended while its payment was being started");
      return null;
    }
    // The basket's time may have run out while the provider was asked, and its seats been taken by another
    // buyer before the minutely job ended the order. Then the buyer must not get a link to pay for them.
    if (!(await stillHeld(tx, row.id, mine.amountCents))) {
      logger.warn({ orderId: row.id, paymentId: mine.id }, "the order lost its seats while its payment was being started");
      await tx.update(payment).set({ status: "failed" }).where(eq(payment.id, mine.id));
      return null;
    }
    const updated = one(
      await tx
        .update(payment)
        .set({
          status: "pending",
          providerPaymentId: result.providerPaymentId,
          checkoutUrl: result.checkoutUrl ?? null,
          qrPayload: result.qrPayload ?? null,
          expiresAt: result.expiresAt,
          providerData: result.data ?? {},
        })
        .where(eq(payment.id, created.id))
        .returning(),
    );

    // The seats stay held until the payment runs out plus the grace (the provider may still settle it),
    // and at least as long as the basket's time. The buyer sees the payment's own end as the deadline.
    const graceUntil = new Date(result.expiresAt.getTime() + PAYMENT_GRACE_MS);
    const until = row.expiresAt && row.expiresAt > graceUntil ? row.expiresAt : graceUntil;
    await tx.update(order).set({ expiresAt: until }).where(eq(order.id, row.id));
    await tx
      .update(performanceSeat)
      .set({ holdExpiresAt: until })
      .where(and(eq(performanceSeat.orderId, row.id), eq(performanceSeat.status, "held")));
    await announceOrder(tx, row.id, "pending_payment");
    return started(updated);
  });
  if (!ready) throw new DomainError("order_not_payable");
  return ready;
}

/** Waits for a payment another request is starting, and hands it back once the provider answered. */
async function waitForStart(paymentId: string): Promise<StartedPayment> {
  const deadline = Date.now() + START_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, START_POLL_MS));
    const [row] = await db().select().from(payment).where(eq(payment.id, paymentId));
    if (!row) break;
    if (row.status === "pending") return started(row);
    if (row.status !== "open") break;
  }
  throw new DomainError("payment_provider_error");
}

/**
 * What the provider says becomes true in our books, in the caller's transaction. Idempotent.
 * Locks the order before the payment, as everything else does (expiring baskets, refunds): the
 * other way round a message and the job that ends baskets could deadlock on the same order.
 */
async function applyState(tx: Tx, paymentId: string, status: ProviderStatus, now: Date): Promise<void> {
  const { state } = status;
  if (state === "pending") return;
  const [ref] = await tx.select({ orderId: payment.orderId }).from(payment).where(eq(payment.id, paymentId));
  if (!ref) return;
  const [theOrder] = await tx.select().from(order).where(eq(order.id, ref.orderId)).for("update");
  if (!theOrder) return;
  const [row] = await tx.select().from(payment).where(eq(payment.id, paymentId)).for("update");
  if (!row) return;
  // The provider gave an end status: remember when, even if we had already closed the payment ourselves.
  if (row.providerSettledAt === null) {
    await tx.update(payment).set({ providerSettledAt: now }).where(eq(payment.id, row.id));
  }
  if (row.status === "paid") return;
  // A payment we gave up on (or that failed) can still turn out paid: the money is the truth.
  if (state !== "paid" && !paymentLive(row.status)) return;
  if (state === "paid") {
    await tx.update(payment).set({ status: "paid", paidAt: now }).where(eq(payment.id, row.id));
    // What the provider charged must be what we asked: never confirm on another amount (a wrong session,
    // a reused account, a config error).
    const charged =
      (status.amountCents === null || status.amountCents === row.amountCents) &&
      (status.currency === null || status.currency.toUpperCase() === CURRENCY);
    if (charged && theOrder.status === "pending_payment" && (await stillHeld(tx, theOrder.id, row.amountCents))) {
      await confirmOrder(tx, theOrder.id, now);
    } else if (row.providerData.needsAttention !== true) {
      // Paid, but this payment cannot confirm the order: it ran out or was cancelled, its seats went to
      // someone else meanwhile, another payment confirmed it already (paid twice), or the provider charged
      // another amount. No tickets for what is no longer there. Not solved here; it is made visible, and
      // the people who can settle it are told — once per payment.
      logger.error(
        {
          orderId: theOrder.id,
          number: theOrder.number,
          paymentId: row.id,
          status: theOrder.status,
          expectedCents: row.amountCents,
          chargedCents: status.amountCents,
          currency: status.currency,
        },
        "a payment came in that cannot confirm its order",
      );
      await tx
        .update(payment)
        .set({ providerData: sql`${payment.providerData} || '{"needsAttention": true}'::jsonb` })
        .where(eq(payment.id, row.id));
      await tellRefunders(tx, { orderId: theOrder.id, number: theOrder.number, amountCents: row.amountCents });
    }
    return;
  }
  await tx.update(payment).set({ status: state }).where(eq(payment.id, row.id));
  // The buyer's page shows what happened; the order itself waits on (they may try again).
  await announceOrder(tx, theOrder.id, theOrder.status);
}

/** A mail to every staff member who may refund (`orders.refund`) about a payment that needs a person. */
async function tellRefunders(tx: Tx, about: { orderId: string; number: string | null; amountCents: number }): Promise<void> {
  if (!about.number) return;
  // One after the other: a transaction runs one query at a time.
  const org = await getOrganization(tx);
  const people = await tx
    .select({ name: user.name, email: user.email, locale: user.locale, userId: user.id })
    .from(staff)
    .innerJoin(role, eq(role.id, staff.roleId))
    .innerJoin(user, eq(user.id, staff.userId))
    .where(arrayContains(role.permissions, ["orders.refund"]));
  for (const p of people) {
    await queueEmail(
      {
        to: p.email,
        template: "paymentNeedsAttention",
        locale: p.locale ?? org?.defaultLocale ?? "nl",
        data: { name: p.name, number: about.number, amountCents: about.amountCents, orderId: about.orderId },
        userId: p.userId,
      },
      tx,
    );
  }
}

/**
 * A message from a provider about a payment: kept once (a repeat changes nothing), then the payment's
 * status is asked from the provider again and applied. A message that could not be processed stays
 * unprocessed, so the provider's retry is handled afresh. A message about a payment we do not know is
 * genuine but not ours (e.g. another payment in the same provider account): `"ignored"`, nothing kept,
 * so the provider does not retry for days. Safe because the buyer only gets the link after we stored
 * the `providerPaymentId`.
 */
export async function handleProviderEvent(
  providerId: string,
  event: { externalEventId: string; providerPaymentId: string; payload: unknown },
  now = new Date(),
): Promise<"processed" | "duplicate" | "ignored"> {
  const configured = await configuredProvider(providerId);
  if (!configured) throw new DomainError("webhook_invalid");
  const { provider, ctx } = configured;
  const [row] = await db()
    .select()
    .from(payment)
    .where(and(eq(payment.provider, provider.id), eq(payment.providerPaymentId, event.providerPaymentId)));
  if (!row) return "ignored";

  const [inserted] = await db()
    .insert(webhookEvent)
    .values({ provider: provider.id, externalId: event.externalEventId, payload: event.payload })
    .onConflictDoNothing()
    .returning({ id: webhookEvent.id });
  let eventId = inserted?.id;
  if (!eventId) {
    const [existing] = await db()
      .select({ id: webhookEvent.id, processedAt: webhookEvent.processedAt })
      .from(webhookEvent)
      .where(and(eq(webhookEvent.provider, provider.id), eq(webhookEvent.externalId, event.externalEventId)));
    if (!existing || existing.processedAt) return "duplicate";
    eventId = existing.id;
  }

  try {
    const status = await provider.getStatus(ctx, { providerPaymentId: event.providerPaymentId, data: row.providerData });
    await db().transaction((tx) => applyState(tx, row.id, status, now));
    await db().update(webhookEvent).set({ processedAt: now, error: null }).where(eq(webhookEvent.id, eventId));
    return "processed";
  } catch (err) {
    logger.error({ err, provider: provider.id, externalId: event.externalEventId }, "a payment message could not be processed");
    await db()
      .update(webhookEvent)
      .set({ error: err instanceof Error ? err.message : String(err) })
      .where(eq(webhookEvent.id, eventId));
    throw err;
  }
}

/**
 * Asks the provider what became of one payment and applies it: the status is fetched outside any
 * transaction (a slow provider holds no lock), then applied in one. This is the one road a payment's
 * state travels, used when a webhook was missed — when the buyer comes back, by the reconcile job, and
 * before starting a new payment. Null when the provider or the payment is unknown.
 */
export async function refreshPayment(
  providerId: string,
  providerPaymentId: string,
  now = new Date(),
): Promise<ProviderPaymentState | null> {
  const configured = await configuredProvider(providerId);
  if (!configured) return null;
  const [row] = await db()
    .select()
    .from(payment)
    .where(and(eq(payment.provider, configured.provider.id), eq(payment.providerPaymentId, providerPaymentId)));
  if (!row) return null;
  const status = await configured.provider.getStatus(configured.ctx, { providerPaymentId, data: row.providerData });
  await db().transaction((tx) => applyState(tx, row.id, status, now));
  return status.state;
}

/**
 * Refreshes the open or pending payments of the order with this secret (a webhook may have been missed)
 * and answers the latest payment. Only this order's payments are touched. A provider that is down is a
 * `payment_provider_error`: the caller (the order page) catches it and shows nothing new.
 */
export async function refreshOrderPayments(token: string, now = new Date()): Promise<StartedPayment> {
  const [row] = await db()
    .select()
    .from(order)
    .where(eq(order.accessTokenHash, hashToken(token)));
  if (!row || row.status === "cart") throw new DomainError("order_not_found");
  const live = await db()
    .select()
    .from(payment)
    .where(and(eq(payment.orderId, row.id), inArray(payment.status, ["open", "pending"]), isNotNull(payment.providerPaymentId)));
  for (const p of live) {
    try {
      await refreshPayment(p.provider, p.providerPaymentId!, now);
    } catch (err) {
      logger.error({ err, paymentId: p.id, provider: p.provider }, "refreshing a payment of the order failed");
      throw new DomainError("payment_provider_error");
    }
  }
  const [last] = await db().select().from(payment).where(eq(payment.orderId, row.id)).orderBy(desc(payment.createdAt)).limit(1);
  if (!last) throw new DomainError("payment_not_found");
  return started(last);
}

/** The latest payment of an order, for its page. */
export async function latestPayment(orderId: string): Promise<StartedPayment | null> {
  const [row] = await db().select().from(payment).where(eq(payment.orderId, orderId)).orderBy(desc(payment.createdAt)).limit(1);
  return row ? started(row) : null;
}
