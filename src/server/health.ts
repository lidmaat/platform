import { and, count, eq, gt, isNotNull, isNull, min, sql } from "drizzle-orm";
import { db } from "@/db";
import { emailLog, payment, webhookEvent } from "@/db/schema";
import { CART_EXPIRY_QUEUE, lastCompleted } from "./queue";

// What GET /api/v1/health and /health/worker report (src/api/routes/setup.ts).

/** The worker runs the job that ends baskets every minute: when it has not finished one for this long, it is late. */
export const WORKER_LATE_MS = 3 * 60_000;

/** Whether the database answers a query now. */
export async function databaseReachable(): Promise<boolean> {
  try {
    await db().execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}

/** Whether the background jobs run: `late` when the minutely job has not finished for WORKER_LATE_MS. */
export async function workerStatus(now = Date.now()) {
  const lastRunAt = await lastCompleted(CART_EXPIRY_QUEUE);
  return { worker: lastRunAt && now - lastRunAt.getTime() < WORKER_LATE_MS ? ("ok" as const) : ("late" as const), lastRunAt };
}

/**
 * A mail normally goes out within seconds; one still waiting after this long means SMTP is down or
 * refuses it (the queue keeps retrying for about three hours, src/server/queue.ts).
 */
export const MAIL_LATE_MS = 15 * 60_000;

/** Whether mail goes out: the oldest mail still waiting, and how many gave up in the last day. */
export async function mailStatus(now = Date.now()) {
  const [waiting] = await db()
    .select({ oldest: min(emailLog.createdAt) })
    .from(emailLog)
    .where(eq(emailLog.status, "queued"));
  const [failed] = await db()
    .select({ n: count() })
    .from(emailLog)
    .where(and(eq(emailLog.status, "failed"), gt(emailLog.createdAt, new Date(now - 24 * 60 * 60_000))));
  const oldestQueuedAt = waiting?.oldest ?? null;
  return {
    mail: oldestQueuedAt && now - oldestQueuedAt.getTime() >= MAIL_LATE_MS ? ("late" as const) : ("ok" as const),
    oldestQueuedAt,
    failedLastDay: failed?.n ?? 0,
  };
}

/** Money a person has to look at, and provider messages that failed in the last day: for monitoring, never a failure here. */
export async function paymentStatus(now = Date.now()) {
  const [attention] = await db()
    .select({ n: count() })
    .from(payment)
    .where(sql`${payment.providerData}->>'needsAttention' = 'true'`);
  const [failed] = await db()
    .select({ n: count() })
    .from(webhookEvent)
    .where(
      and(isNull(webhookEvent.processedAt), isNotNull(webhookEvent.error), gt(webhookEvent.receivedAt, new Date(now - 24 * 60 * 60_000))),
    );
  return { paymentsNeedingAttention: attention?.n ?? 0, failedWebhooksLastDay: failed?.n ?? 0 };
}
