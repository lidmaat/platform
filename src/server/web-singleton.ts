import { Client } from "pg";
import { ADVISORY_LOCKS, CONNECT_TIMEOUT_MS } from "@/db";
import { env } from "@/env";
import { logger } from "./logger";
import { shutdown } from "./process";

/**
 * Exactly one web process may run against this database: the rate limits, the hold trackers and
 * the realtime fan-out all live in its memory (compose.prod.yaml runs one app container on purpose).
 * A session-level advisory lock enforces it — a second web process refuses to start. The worker
 * container (dist/worker.mjs) does not take this lock.
 *
 * The lock lives on a connection of its own, not one from the pool: a session lock belongs to its
 * connection, and a pool hands connections out again. When that connection drops (Postgres restarts,
 * the network fails), Postgres lets the lock go; this process then takes it again, with growing waits.
 * If another web process took it meanwhile, this one shuts down rather than run as a second one.
 */

/** Seen in pg_stat_activity: the connection that holds the lock. */
export const WEB_LOCK_APPLICATION_NAME = "lidmaat-web-lock";

// Waits between attempts to take the lock again after its connection dropped: 1 s, doubling to 30 s.
const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 30_000;

export class WebLockTakenError extends Error {
  constructor() {
    super(
      "another web process is already running against this database: Lidmaat expects exactly one web process (see README, Self-hosting)",
    );
    this.name = "WebLockTakenError";
  }
}

export interface WebLock {
  /** Gives the lock back (`pg_advisory_unlock`) and closes its connection; no new attempts after this. */
  release(): Promise<void>;
}

/** A new connection holding the lock; `onDrop` runs when that connection ends by itself. */
async function connectAndLock(onDrop: () => void): Promise<Client> {
  // keepAlive: a connection that silently died (network) is noticed too.
  const client = new Client({
    connectionString: env().DATABASE_URL,
    keepAlive: true,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    application_name: WEB_LOCK_APPLICATION_NAME,
  });
  // Without an error listener a dropped connection would end the process; "end" follows and is handled there.
  client.on("error", (err) => logger.warn({ err }, "the web-singleton lock's connection failed"));
  try {
    await client.connect();
    const { rows } = await client.query<{ ok: boolean }>("select pg_try_advisory_lock($1) as ok", [ADVISORY_LOCKS.webProcess]);
    if (!rows[0]?.ok) throw new WebLockTakenError();
  } catch (err) {
    await client.end().catch(() => {});
    throw err;
  }
  client.once("end", onDrop);
  return client;
}

/**
 * Takes the web-singleton lock, or throws `WebLockTakenError` when another web process holds it. `onLost` runs when
 * the lock was lost and another process holds it now; by default this process logs it and shuts down (exit code 1).
 */
export async function takeWebSingletonLock(options: { onLost?: (err: WebLockTakenError) => void } = {}): Promise<WebLock> {
  const onLost =
    options.onLost ??
    ((err: WebLockTakenError) => {
      logger.fatal({ err }, "lost the web-singleton lock to another web process");
      void shutdown("web-singleton lock lost", 1);
    });
  let client: Client | undefined;
  let released = false;
  let retry: NodeJS.Timeout | undefined;
  let wait = RETRY_FIRST_MS;

  const dropped = () => {
    if (released) return;
    client = undefined;
    logger.warn("the web-singleton lock's connection dropped; taking the lock again");
    tryAgainLater();
  };

  const tryAgainLater = () => {
    retry = setTimeout(() => {
      retry = undefined;
      void (async () => {
        if (released) return;
        try {
          const taken = await connectAndLock(dropped);
          // Released while connecting: give it straight back.
          if (released) return void (await unlock(taken));
          client = taken;
          wait = RETRY_FIRST_MS;
          logger.info("took the web-singleton lock again");
        } catch (err) {
          if (err instanceof WebLockTakenError) return onLost(err);
          logger.warn({ err }, "could not take the web-singleton lock again; trying later");
          wait = Math.min(wait * 2, RETRY_MAX_MS);
          tryAgainLater();
        }
      })();
    }, wait);
    retry.unref();
  };

  client = await connectAndLock(dropped);
  return {
    async release() {
      released = true;
      clearTimeout(retry);
      const held = client;
      client = undefined;
      if (held) await unlock(held);
    },
  };
}

async function unlock(client: Client): Promise<void> {
  client.removeAllListeners("end");
  try {
    await client.query("select pg_advisory_unlock($1)", [ADVISORY_LOCKS.webProcess]);
  } finally {
    await client.end().catch(() => {});
  }
}
