import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ADVISORY_LOCKS, db } from "@/db";
import { env } from "@/env";
import { resetDatabase } from "@test/helpers";
import { takeWebSingletonLock, WEB_LOCK_APPLICATION_NAME, type WebLock, WebLockTakenError } from "./web-singleton";

// One web process per database: the second one refuses to start. Checked against what Postgres itself
// says (pg_locks), not only against what takeWebSingletonLock answers.

/** The backends that hold the web-singleton lock right now. */
async function holders(): Promise<number[]> {
  const result = await db().execute<{ pid: number }>(
    sql`select pid from pg_locks where locktype = 'advisory' and objid = ${ADVISORY_LOCKS.webProcess} and granted`,
  );
  return result.rows.map((r) => r.pid);
}

/** Cuts the lock's connection from the database side, as a Postgres restart would. */
const dropLockConnection = () =>
  db().execute(sql`select pg_terminate_backend(pid) from pg_stat_activity where application_name = ${WEB_LOCK_APPLICATION_NAME}`);

const opened: { release(): Promise<void> }[] = [];
async function take(options?: Parameters<typeof takeWebSingletonLock>[0]): Promise<WebLock> {
  const lock = await takeWebSingletonLock(options);
  opened.push(lock);
  return lock;
}

afterEach(async () => {
  for (const lock of opened.splice(0)) await lock.release().catch(() => {});
});

describe("takeWebSingletonLock", () => {
  it("holds the lock on one connection, refuses a second process, and gives it back on release", async () => {
    await resetDatabase();
    const first = await take();
    const [holder, ...others] = await holders();
    expect(holder).toEqual(expect.any(Number));
    expect(others).toEqual([]);

    await expect(takeWebSingletonLock()).rejects.toBeInstanceOf(WebLockTakenError);
    // The refused attempt left nothing behind.
    expect(await holders()).toEqual([holder]);

    await first.release();
    expect(await holders()).toEqual([]);
    const next = await take();
    expect(await holders()).toHaveLength(1);
    await next.release();
    expect(await holders()).toEqual([]);
  });

  it("takes the lock again on a new connection when its connection drops", async () => {
    await resetDatabase();
    const onLost = vi.fn();
    await take({ onLost });
    const [before] = await holders();

    await dropLockConnection();
    await vi.waitFor(
      async () => {
        const now = await holders();
        expect(now).toHaveLength(1);
        expect(now[0]).not.toBe(before);
      },
      { timeout: 5_000 },
    );
    expect(onLost).not.toHaveBeenCalled();
  });

  it("calls onLost when another process took the lock while its connection was gone", async () => {
    await resetDatabase();
    const onLost = vi.fn();
    await take({ onLost });
    const other = new Client({ connectionString: env().DATABASE_URL });
    await other.connect();
    try {
      await dropLockConnection();
      // The other process gets in first (the retry waits a second).
      await vi.waitFor(async () => {
        const { rows } = await other.query<{ ok: boolean }>("select pg_try_advisory_lock($1) as ok", [ADVISORY_LOCKS.webProcess]);
        expect(rows[0]?.ok).toBe(true);
      });
      await vi.waitFor(() => expect(onLost).toHaveBeenCalledWith(expect.any(WebLockTakenError)), { timeout: 5_000 });
    } finally {
      await other.end();
    }
  });
});
