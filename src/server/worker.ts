import { pool } from "@/db";
import { runMigrations } from "@/db/migrate";
import { onShutdown, registerProcessHandlers, shutdown } from "@/server/process";
import { DEFAULT_TIMEZONE } from "@/core/locale";
import { clearOldAuditIps } from "@/modules/audit";
import { cleanupUnusedFiles } from "@/modules/files";
import { deleteOldMailLogs } from "@/modules/mail";
import { closeMailTransport, registerEmailWorker } from "@/modules/mail/worker";
import { logger } from "@/server/logger";
import { heartbeat, watchWorker, WORKER_STALL_MS } from "@/server/worker-watch";
import { EXPIRE_BATCH, expireCarts, pruneOldOrders, reconcileRefunds } from "@/modules/orders";
import { releaseRenewals } from "@/modules/subscriptions";
import { offerFreePlaces, pruneWaitingLists } from "@/modules/waiting-list";
import { pruneWebhookEvents, reconcilePayments } from "@/modules/payments";
import {
  AUDIT_CLEANUP_QUEUE,
  CART_EXPIRY_QUEUE,
  FILE_CLEANUP_QUEUE,
  MAIL_LOG_CLEANUP_QUEUE,
  PAYMENT_RECONCILE_QUEUE,
  RETENTION_QUEUE,
  queue,
  stopQueue,
} from "@/server/queue";

// Background jobs (mails, PDFs, releasing expired seat holds, ...) — design doc 02 §2.4.
// Runs inline in the web process (WORKER_MODE=inline) or standalone (see the end of this file).

export async function startWorker(): Promise<void> {
  const boss = await queue({ worker: true });
  await registerEmailWorker(boss);

  // Every night at 03:30: remove uploads nothing refers to.
  await boss.schedule(FILE_CLEANUP_QUEUE, "30 3 * * *", null, { tz: DEFAULT_TIMEZONE });
  await boss.work(FILE_CLEANUP_QUEUE, async () => {
    await cleanupUnusedFiles();
  });

  // Every night at 03:40: clear IP addresses older than 90 days (design doc 03 §audit_log).
  await boss.schedule(AUDIT_CLEANUP_QUEUE, "40 3 * * *", null, { tz: DEFAULT_TIMEZONE });
  await boss.work(AUDIT_CLEANUP_QUEUE, async () => {
    const cleared = await clearOldAuditIps();
    if (cleared > 0) logger.info({ cleared }, "cleared old IP addresses from the audit log");
  });

  // Every night at 03:50: remove mail log rows older than 2 years (design doc 03 §email_log).
  await boss.schedule(MAIL_LOG_CLEANUP_QUEUE, "50 3 * * *", null, { tz: DEFAULT_TIMEZONE });
  await boss.work(MAIL_LOG_CLEANUP_QUEUE, async () => {
    const removed = await deleteOldMailLogs();
    if (removed > 0) logger.info({ removed }, "removed old rows from the mail log");
  });

  // Every night at 04:00: what never became a sale is not kept for ever (design doc 03 §bewaartermijnen): baskets that ran
  // out go, buyers of orders that were never paid are cleared, old provider messages go.
  await boss.schedule(RETENTION_QUEUE, "0 4 * * *", null, { tz: DEFAULT_TIMEZONE });
  await boss.work(RETENTION_QUEUE, async () => {
    const orders = await pruneOldOrders();
    const messages = await pruneWebhookEvents();
    const waiting = await pruneWaitingLists();
    if (orders.removed + orders.anonymised + messages + waiting > 0)
      logger.info({ ...orders, messages, waiting }, "removed or cleared old order data");
  });

  // Every minute: baskets whose time is over give their seats back. Buyers never wait for this
  // (a seat of an over basket can be taken anyway); it keeps the seat map and the counts true.
  await boss.schedule(CART_EXPIRY_QUEUE, "* * * * *", null, { tz: DEFAULT_TIMEZONE });
  await boss.work(CART_EXPIRY_QUEUE, async () => {
    let ended = 0;
    for (;;) {
      const batch = await expireCarts();
      ended += batch;
      if (batch < EXPIRE_BATCH) break;
    }
    if (ended > 0) logger.info({ ended }, "ended baskets whose time was over");
    const released = await releaseRenewals();
    if (released > 0) logger.info({ released }, "freed seats of subscriptions that were not renewed in time");
    const waiting = await offerFreePlaces();
    if (waiting.offered + waiting.ended > 0) logger.info(waiting, "offered free places to the waiting lists");
    // A finished run is the worker's heartbeat (src/server/worker-watch.ts).
    await heartbeat();
  });

  // Every minute, on its own queue: payments whose provider message was missed are asked again, batch
  // by batch, each of them once per run.
  await boss.schedule(PAYMENT_RECONCILE_QUEUE, "* * * * *", null, { tz: DEFAULT_TIMEZONE });
  await boss.work(PAYMENT_RECONCILE_QUEUE, async () => {
    let checked = 0;
    let failed = 0;
    let after: string | null = null;
    do {
      const batch: Awaited<ReturnType<typeof reconcilePayments>> = await reconcilePayments(new Date(), after);
      checked += batch.checked;
      failed += batch.failed;
      after = batch.next;
    } while (after !== null);
    if (checked > 0) logger.info({ checked, failed }, "reconciled payments whose provider message was missed");
    // Refunds the provider did not answer in time, or is still paying back: same provider, same minute.
    const refunds = await reconcileRefunds();
    if (refunds.checked > 0 || refunds.failed > 0) logger.info(refunds, "reconciled pending refunds");
  });

  logger.info("worker started");
}

export async function stopWorker(): Promise<void> {
  await stopQueue();
  closeMailTransport();
}

// Standalone worker process: `pnpm worker` (prod) or `pnpm dev:worker`, with WORKER_MODE=off on
// the web process. Imported by the web process (src/server/startup.ts), this part does not run.
if (import.meta.main) {
  registerProcessHandlers();
  onShutdown(async () => {
    await stopWorker();
    await pool().end();
  });

  try {
    // Like the web process (src/server/startup.ts): whichever starts first migrates, the other waits
    // for the lock, so the worker never runs on an older schema.
    await runMigrations();
    await startWorker();
    await heartbeat();
  } catch (err) {
    logger.fatal({ err }, "failed to start worker");
    process.exit(1);
  }
  // A worker that stopped working without crashing exits, so its container restarts (restart: unless-stopped).
  watchWorker(() => {
    logger.fatal({ stalledForMs: WORKER_STALL_MS }, "the worker has not finished its minutely job for too long; restarting");
    void shutdown("worker stalled", 1);
  });
}
