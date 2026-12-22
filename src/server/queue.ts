import { sql } from "drizzle-orm";
import { type Db, PgBoss, type QueueOptions } from "pg-boss";
import { db, type Reader } from "@/db";
import { env } from "@/env";
import { logger } from "@/server/logger";
import { DRAIN_TIMEOUT_MS } from "@/server/drain";
import { SHUTDOWN_TIMEOUT_MS } from "@/server/process";
import { processState } from "@/server/process-state";
import { bindNumbered } from "./bind-numbered";

// The job queue (pg-boss, design doc 02 §2.4). Any process can send jobs with queue(); only the
// process that runs startWorker() (src/server/worker.ts) processes them.

// Every queue and its settings. Jobs are handled in src/server/worker.ts (cleanup) and
// src/modules/mail/worker.ts (mail). This file imports no module, so modules can import it.

export const EMAIL_QUEUE = "email.send";
export const FILE_CLEANUP_QUEUE = "files.cleanup";
export const AUDIT_CLEANUP_QUEUE = "audit.cleanup";
export const MAIL_LOG_CLEANUP_QUEUE = "mail.cleanup";
export const CART_EXPIRY_QUEUE = "orders.expire-carts";
export const PAYMENT_RECONCILE_QUEUE = "payments.reconcile";
export const RETENTION_QUEUE = "data.retention";

const DAY = 60 * 60 * 24;

// Mail: 11 attempts over about three hours (from 1 minute apart, doubling, at most 30 minutes apart,
// with jitter), so an SMTP outage during a sale does not fail every order mail. Finished jobs are deleted
// after a day; email_log keeps the record. The cleanups retry twice and keep a week.
export const emailQueueOptions = { retryLimit: 10, retryDelay: 60, retryBackoff: true, retryDelayMax: 30 * 60, deleteAfterSeconds: DAY };
const cleanupQueueOptions = { retryLimit: 2, retryDelay: 600, deleteAfterSeconds: DAY * 7 };

const QUEUES = {
  [EMAIL_QUEUE]: emailQueueOptions,
  [FILE_CLEANUP_QUEUE]: cleanupQueueOptions,
  [AUDIT_CLEANUP_QUEUE]: cleanupQueueOptions,
  [MAIL_LOG_CLEANUP_QUEUE]: cleanupQueueOptions,
  [RETENTION_QUEUE]: cleanupQueueOptions,
  // Every minute; a missed run is made up by the next one, so no retries and no history to keep.
  [CART_EXPIRY_QUEUE]: { retryLimit: 0, deleteAfterSeconds: 60 * 60 },
  // Its own queue: a slow or down payment provider must not hold up expiring baskets.
  [PAYMENT_RECONCILE_QUEUE]: { retryLimit: 0, deleteAfterSeconds: 60 * 60 },
} satisfies Record<string, Partial<QueueOptions>>;

const state = processState("queue", () => ({ boss: undefined as Promise<PgBoss> | undefined, worker: false }));

/**
 * The started pg-boss instance, with every queue created. Without `worker` it only sends
 * jobs: no maintenance and no cron of its own; the process that runs the
 * worker (src/server/worker.ts) asks for `worker: true` before anything else uses the queue.
 */
export async function queue(options: { worker?: boolean } = {}): Promise<PgBoss> {
  const worker = options.worker ?? false;
  if (state.boss && worker && !state.worker) await stopQueue();
  state.boss ??= (async () => {
    const boss = new PgBoss({ connectionString: env().DATABASE_URL, supervise: worker, schedule: worker });
    boss.on("error", (err) => logger.error({ err }, "pg-boss error"));
    await boss.start();
    for (const [name, queueOptions] of Object.entries(QUEUES)) await ensureQueue(boss, name, queueOptions);
    state.worker = worker;
    return boss;
  })().catch((err: unknown) => {
    state.boss = undefined;
    throw err;
  });
  return state.boss;
}

/** Web and worker start together: when both create the same queue, the loser finds it there. */
async function ensureQueue(boss: PgBoss, name: string, options: Partial<QueueOptions>): Promise<void> {
  if (await boss.getQueue(name)) return void (await boss.updateQueue(name, options));
  try {
    await boss.createQueue(name, options);
  } catch (err) {
    if (!(await boss.getQueue(name))) throw err;
  }
}

/**
 * Send options that put the job in the caller's transaction: it only exists
 * once the transaction commits, and disappears with it when it rolls back.
 *
 *   await boss.send(QUEUE, data, { ...options, ...inTransaction(tx) })
 */
export function inTransaction(tx: Reader): { db: Db } {
  return {
    db: {
      async executeSql(text, values = []) {
        // pg-boss writes numbered parameters ($1, $2, …); drizzle binds them in their place.
        const result = await tx.execute(bindNumbered(text, values));
        return { rows: result.rows };
      },
    },
  };
}

/** How long pg-boss waits for running jobs: what the watchdog of the whole shutdown leaves after draining requests. */
const QUEUE_STOP_TIMEOUT_MS = SHUTDOWN_TIMEOUT_MS - DRAIN_TIMEOUT_MS - 5_000;

/**
 * When a job of this queue last finished, from any process: null when none is kept (pg-boss deletes them after
 * the queue's deleteAfterSeconds) or the queue's tables are not there yet.
 */
export async function lastCompleted(name: string): Promise<Date | null> {
  try {
    const result = await db().execute<{ last: Date | string | null }>(
      sql`select max(completed_on) as last from pgboss.job where name = ${name} and completed_on is not null`,
    );
    const last = result.rows[0]?.last;
    return last ? new Date(last) : null;
  } catch {
    return null;
  }
}

/** Stops pg-boss, waiting for running jobs (a job still busy after the timeout is left to retry). */
export async function stopQueue(): Promise<void> {
  const boss = state.boss;
  state.boss = undefined;
  state.worker = false;
  await (await boss)?.stop({ graceful: true, timeout: QUEUE_STOP_TIMEOUT_MS });
}
