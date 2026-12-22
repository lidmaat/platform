import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { logger } from "./logger";
import { processState } from "./process-state";

// Is the worker still working? The job that ends baskets runs every minute (src/server/worker.ts); each run that
// finishes is a heartbeat. A worker can stall without crashing (its queue connection gone, a job that never returns),
// and Docker only restarts a container whose process ends: so the standalone worker watches its own heartbeat and
// exits when it stops, and its container's healthcheck reads the heartbeat file (compose.prod.yaml).

/** Written on every heartbeat; the worker container's healthcheck checks how old it is. */
export const HEARTBEAT_FILE = path.join(tmpdir(), "lidmaat-worker-heartbeat");

/** How long without a heartbeat before the standalone worker gives up and exits (the minutely job missed five times). */
export const WORKER_STALL_MS = 5 * 60_000;
/** How often the watchdog looks. */
const CHECK_EVERY_MS = 60_000;

const state = processState("worker-watch", () => ({ lastBeat: Date.now(), timer: undefined as NodeJS.Timeout | undefined }));

/** A finished run of the minutely job: the worker is alive. Writing the file may fail (read-only disk): only logged. */
export async function heartbeat(now = Date.now(), file = HEARTBEAT_FILE): Promise<void> {
  state.lastBeat = now;
  await writeFile(file, new Date(now).toISOString()).catch((err: unknown) =>
    logger.warn({ err, file }, "could not write the worker heartbeat"),
  );
}

/** Whether the worker has gone `stallMs` without a heartbeat. */
export const stalled = (now = Date.now(), stallMs = WORKER_STALL_MS): boolean => now - state.lastBeat > stallMs;

/**
 * Checks the heartbeat every minute and calls `onStall` once when it stopped for WORKER_STALL_MS. Counts from now:
 * the worker just started. Returns how to stop watching.
 */
export function watchWorker(onStall: () => void, options: { stallMs?: number; everyMs?: number } = {}): () => void {
  state.lastBeat = Date.now();
  clearInterval(state.timer);
  const timer = setInterval(() => {
    if (!stalled(Date.now(), options.stallMs)) return;
    clearInterval(timer);
    onStall();
  }, options.everyMs ?? CHECK_EVERY_MS);
  timer.unref();
  state.timer = timer;
  return () => clearInterval(timer);
}

/** How often a web process without a worker of its own (WORKER_MODE=off) checks that some worker runs. */
export const WORKER_CHECK_MS = 5 * 60_000;

/**
 * For a web process with WORKER_MODE=off: the jobs run in another container (compose.prod.yaml's `worker`). When none
 * runs (a compose file without that service), no mail goes out and no basket expires, silently. Every WORKER_CHECK_MS
 * this asks `status` (the minutely job's last run, src/server/health.ts) and logs an error while no worker is running,
 * and once when one runs again. A check that fails (the database is down) is skipped. Returns how to stop.
 */
export function warnWithoutWorker(status: () => Promise<"ok" | "late">, options: { everyMs?: number } = {}): () => void {
  let missing = false;
  const timer = setInterval(() => {
    void status()
      .then((worker) => {
        if (worker === "late") {
          missing = true;
          logger.error(
            "no background worker has finished a job for a while: mails are not sent and baskets do not expire. " +
              "Run the worker service (compose.prod.yaml) or set WORKER_MODE=inline on the app (README, Upgrading).",
          );
        } else if (missing) {
          missing = false;
          logger.info("a background worker is running again");
        }
      })
      .catch(() => {});
  }, options.everyMs ?? WORKER_CHECK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
