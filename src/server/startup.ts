import path from "node:path";
import { pathToFileURL } from "node:url";
import { env } from "@/env";
import { logger } from "@/server/logger";
import { drain } from "@/server/drain";
import { onShutdown, registerProcessHandlers } from "@/server/process";
import { stopQueue } from "@/server/queue";
import { pool } from "@/db";
import { backfillPlanCounts, runMigrations } from "@/db/migrate";
import { checkStorage } from "@/modules/files";
import { stopRealtime } from "@/modules/realtime";
import { announceSetup } from "@/modules/setup";
import { workerStatus } from "./health";
import { takeWebSingletonLock } from "./web-singleton";
import { warnWithoutWorker } from "./worker-watch";

type Worker = typeof import("@/server/worker");

/**
 * The background worker, built apart by esbuild (`pnpm build:worker`): the mail templates
 * render with react-dom/server, which Next.js refuses in its own bundles. Same process;
 * the pool and the queue are shared through src/server/process-state.ts.
 */
async function loadWorker(): Promise<Worker> {
  const file = pathToFileURL(path.join(process.cwd(), "dist/worker.mjs")).href;
  return (await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ file)) as Worker;
}

/**
 * Startup of the web process (src/instrumentation.ts). Migrations finish before Next.js
 * serves the first request. When anything fails, the process stops: Next.js would keep
 * running and answer every request with a 500, so the container restarts instead.
 */
export async function start(): Promise<void> {
  try {
    await startUp();
  } catch (err) {
    // Not the logger: it reads the environment, which may be what failed.
    console.error("Lidmaat failed to start:", err);
    process.exit(1);
  }
}

async function startUp(): Promise<void> {
  const config = env();
  await checkStorage();
  // In every environment, so `pnpm dev` picks up new migrations on its own too.
  await runMigrations();
  await backfillPlanCounts();
  // One web process per database: the lock is held on a connection of its own until shutdown.
  const webLock = await takeWebSingletonLock();
  // Next.js only console.error()s an uncaught exception and keeps running; ours log through
  // pino and shut down cleanly.
  registerProcessHandlers();
  const worker = config.WORKER_MODE === "inline" ? await loadWorker() : undefined;
  await worker?.startWorker();
  // Without a worker here, another container must run the jobs: say so in the log when none does.
  const stopWarning = worker ? undefined : warnWithoutWorker(async () => (await workerStatus()).worker);
  // SIGTERM/SIGINT: a running job finishes before the process exits. Needs
  // NEXT_MANUAL_SIG_HANDLE=true (package.json, Dockerfile), or Next.js exits without waiting.
  // One step failing must not skip the others: the pool is always closed. Without a worker
  // here (WORKER_MODE=off) the web process still sends jobs, so its queue stops too.
  onShutdown(async () => {
    const failures: unknown[] = [];
    const finishRequests = async () => {
      const left = await drain();
      if (left > 0) logger.warn({ left }, "requests still running at shutdown");
    };
    stopWarning?.();
    for (const step of [
      finishRequests,
      stopRealtime,
      () => (worker ? worker.stopWorker() : stopQueue()),
      // Give the web-singleton lock back, so a starting process can take it at once.
      () => webLock.release(),
      () => pool().end(),
    ]) {
      try {
        await step();
      } catch (err) {
        logger.error({ err }, "shutdown step failed");
        failures.push(err);
      }
    }
    if (failures.length > 0) throw failures[0];
  });
  void announceSetup().catch((err: unknown) => logger.error({ err }, "setup check failed"));
}
