import { and, asc, count, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, or } from "drizzle-orm";
import { db } from "@/db";
import { payment, webhookEvent } from "@/db/schema";
import { logger } from "@/server/logger";
import { processState } from "@/server/process-state";
import { refreshPayment } from "./payments";

// Catching up on provider messages that never arrived (design doc 02 §2.10): the job runs every minute on its
// own queue (PAYMENT_RECONCILE_QUEUE in src/server/queue.ts), so a slow or down provider never holds up
// expiring baskets. It asks about payments that have a providerPaymentId (cash and old failed attempts are
// not the provider's business) and that are either still pending past their end, or already ended by us
// (expired/cancelled) without the provider's final word (`provider_settled_at`).

/** How many payments one batch holds; the worker goes on with the next batch while `next` is set. */
export const RECONCILE_BATCH = 20;
/** How many are asked at once; one failing payment never holds up the others. */
const RECONCILE_CONCURRENCY = 3;
/** Stop asking this long after the payment's end, and warn: the provider will not say more. */
const RECONCILE_WINDOW_MS = 24 * 60 * 60_000;

/** How many were left alone when it was last logged: the job runs every minute, and they stay. */
const logged = processState("payments-left-alone", () => ({ leftAlone: 0 }));

/**
 * Asks about one batch of payments, oldest first. A payment can stay a candidate after it was asked (the
 * provider is down, or still says `pending`), so a run goes through them with a cursor: pass `next` back as
 * `after` until it is null. That asks each payment once per run.
 */
export async function reconcilePayments(
  now = new Date(),
  after: string | null = null,
): Promise<{ checked: number; failed: number; leftAlone: number; next: string | null }> {
  const unsettled = and(
    isNotNull(payment.providerPaymentId),
    or(
      and(eq(payment.status, "pending"), lte(payment.expiresAt, now)),
      and(inArray(payment.status, ["expired", "cancelled"]), isNull(payment.providerSettledAt)),
    ),
  );
  // The window is part of the query: payments past it never take a place in a batch.
  const cutoff = new Date(now.getTime() - RECONCILE_WINDOW_MS);
  const recent = or(gte(payment.expiresAt, cutoff), and(isNull(payment.expiresAt), gte(payment.updatedAt, cutoff)));
  const tooOld = or(lt(payment.expiresAt, cutoff), and(isNull(payment.expiresAt), lt(payment.updatedAt, cutoff)));

  // Counted once per run, with its first batch.
  let leftAlone = 0;
  if (after === null) {
    const [old] = await db().select({ n: count() }).from(payment).where(and(unsettled, tooOld));
    leftAlone = old?.n ?? 0;
    if (leftAlone > logged.leftAlone)
      logger.warn({ leftAlone }, "payments more than a day past their end without the provider's final word are left alone");
    logged.leftAlone = leftAlone;
  }

  const due = await db()
    .select()
    .from(payment)
    .where(and(unsettled, recent, after === null ? undefined : gt(payment.id, after)))
    // Ids are uuidv7: oldest first, and exact as a cursor.
    .orderBy(asc(payment.id))
    .limit(RECONCILE_BATCH);
  let failed = 0;
  for (let i = 0; i < due.length; i += RECONCILE_CONCURRENCY) {
    await Promise.all(
      due.slice(i, i + RECONCILE_CONCURRENCY).map(async (p) => {
        try {
          await refreshPayment(p.provider, p.providerPaymentId!, now);
        } catch (err) {
          failed += 1;
          logger.error({ err, paymentId: p.id, provider: p.provider }, "reconciling a payment failed");
        }
      }),
    );
  }
  const next = due.length === RECONCILE_BATCH ? due[due.length - 1]!.id : null;
  return { checked: due.length, failed, leftAlone, next };
}

/** Processed provider messages are kept this long (to see what came in), then removed: they may carry buyer data. */
const WEBHOOK_RETENTION_DAYS = 90;

/** Removes processed provider messages older than WEBHOOK_RETENTION_DAYS. Unprocessed ones stay: they still need a look. */
export async function pruneWebhookEvents(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - WEBHOOK_RETENTION_DAYS * 24 * 3600_000);
  const removed = await db()
    .delete(webhookEvent)
    .where(and(isNotNull(webhookEvent.processedAt), lt(webhookEvent.receivedAt, cutoff)))
    .returning({ id: webhookEvent.id });
  return removed.length;
}
