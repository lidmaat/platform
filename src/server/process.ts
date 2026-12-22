import { logger } from "./logger";
import { processState } from "./process-state";

// Process lifecycle for the web process (src/server/startup.ts) and src/server/worker.ts: one shutdown path for signals
// and fatal errors, run at most once and cut off when it hangs.

/**
 * How long a shutdown may take before the process exits anyway. A running job gets most of it
 * (QUEUE_STOP_TIMEOUT_MS); compose.prod.yaml's stop_grace_period (30 s) must stay above it, or
 * Docker kills the process before it can say why.
 */
export const SHUTDOWN_TIMEOUT_MS = 25_000;

const state = processState("lifecycle", () => ({ cleanup: async () => {}, closing: false }));

/** What to close on shutdown (server, worker, pool). The process exits afterwards. */
export function onShutdown(fn: () => Promise<void>): void {
  state.cleanup = fn;
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

export async function shutdown(reason: string, exitCode = 0): Promise<void> {
  if (state.closing) return;
  state.closing = true;
  logger.info({ reason }, "shutting down");
  setTimeout(() => {
    logger.error("shutdown took too long, exiting");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();
  try {
    await state.cleanup();
  } catch (err) {
    logger.error({ err }, "error during shutdown");
    exitCode ||= 1;
  }
  process.exit(exitCode);
}

/**
 * Logs uncaught errors through pino. An uncaught exception leaves the process in an
 * unknown state, so it shuts down (the container restarts it); a rejection is only logged.
 */
export function registerProcessHandlers(): void {
  process.on("uncaughtException", (err) => {
    logger.fatal({ err }, "uncaught exception");
    void shutdown("uncaughtException", 1);
  });
  process.on("unhandledRejection", (err) => {
    logger.error({ err }, "unhandled rejection");
  });
}
