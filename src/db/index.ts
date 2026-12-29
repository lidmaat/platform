import { DomainError, type ErrorCode } from "@/core/errors";
import { eq, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "@/env";
import { logger } from "@/server/logger";
import * as schema from "./schema";
import { processState } from "@/server/process-state";

export type Db = NodePgDatabase<typeof schema>;
/** The `tx` inside `db().transaction(async (tx) => ...)`. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/**
 * Where a read function reads: db() by default, the caller's `tx` inside a transaction.
 * Never db() inside a transaction: that waits for a second connection while holding one,
 * and enough of those at once use up the pool and wait on each other forever.
 */
export type Reader = Db | Tx;

// One pool for the whole process, however often Next.js loads this module (src/server/process-state.ts).
const state = processState("db", () => ({ pool: undefined as Pool | undefined, db: undefined as Db | undefined }));

/** Connections per process. */
export const POOL_SIZE = 10;
/** A connection that takes longer than this to open fails the request, instead of waiting for ever. */
export const CONNECT_TIMEOUT_MS = 10_000;
/** A transaction left open this long (a crashed request) is ended by the database, releasing its locks. */
const IDLE_IN_TRANSACTION_MS = 60_000;

export function pool(): Pool {
  if (!state.pool) {
    state.pool = new Pool({
      connectionString: env().DATABASE_URL,
      max: POOL_SIZE,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_MS,
    });
    // An idle client that loses its connection (database restart) emits here; without a
    // listener that error would end the process. The pool replaces the client by itself.
    state.pool.on("error", (err) => logger.error({ err }, "idle database client failed"));
  }
  return state.pool;
}

export function db(): Db {
  state.db ??= drizzle({ client: pool(), schema });
  return state.db;
}

/**
 * The one row of a query that always returns one: INSERT … RETURNING, or an aggregate
 * (count, max) without GROUP BY. For a lookup that may find nothing, check the row instead.
 */
export function one<T>(rows: T[]): T {
  const [row] = rows;
  if (row === undefined) throw new Error("Expected the query to return a row");
  return row;
}

/**
 * Takes a transaction-wide advisory lock (ADVISORY_LOCKS below): whoever asks while it is
 * held waits until the transaction ends. `sub` narrows it to one thing, e.g. an email address.
 */
export async function advisoryLock(tx: Tx, key: number, sub?: string): Promise<void> {
  await tx.execute(
    sub === undefined ? sql`select pg_advisory_xact_lock(${key})` : sql`select pg_advisory_xact_lock(${key}, hashtext(${sub}))`,
  );
}

/**
 * Locks one row by id (`select … for update`) and returns it; `notFound` when it is not there.
 *
 * Lock order, to keep two staff members from deadlocking: always lock the parent before its
 * children (an event before its performances and ticket types), never the other way round.
 *
 * `strength`: "no key update" for a row that others only point at while it is locked (writing an order line for a performance).
 */
export async function lockRow<T extends PgTable & { id: PgColumn }>(
  tx: Tx,
  table: T,
  id: string,
  notFound: ErrorCode,
  strength: "update" | "no key update" = "update",
): Promise<T["$inferSelect"]> {
  const source: PgTable = table;
  const [row] = await tx.select().from(source).where(eq(table.id, id)).for(strength);
  if (!row) throw new DomainError(notFound);
  return row;
}

// --- Errors from PostgreSQL

// Errors from PostgreSQL, as drizzle wraps them: the driver's error sits in `cause`.
// The codes are the SQLSTATEs of https://www.postgresql.org/docs/current/errcodes-appendix.html

const UNIQUE_VIOLATION = "23505";
export const FOREIGN_KEY_VIOLATION = "23503";
export const CHECK_VIOLATION = "23514";
const EXCLUSION_VIOLATION = "23P01";

/** The code and the constraint of a database error, or undefined when `err` is not one. */
export function pgError(err: unknown): { code?: string; constraint?: string } | undefined {
  return (err as { cause?: { code?: string; constraint?: string } } | null)?.cause;
}

/** What a kind of violation becomes: one code for all, or a code per constraint name. */
type Rule = ErrorCode | Readonly<Record<string, ErrorCode>>;

/**
 * Runs a database write and turns the violations it names into our error codes. A violation
 * with no rule (or a constraint no rule names) passes through: that is a bug, not the user's
 * mistake.
 */
export async function withPgErrors<T>(
  fn: () => Promise<T>,
  rules: { unique?: Rule; foreignKey?: Rule; check?: Rule; exclusion?: Rule },
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const pg = pgError(err);
    const byCode = {
      [UNIQUE_VIOLATION]: rules.unique,
      [FOREIGN_KEY_VIOLATION]: rules.foreignKey,
      [CHECK_VIOLATION]: rules.check,
      [EXCLUSION_VIOLATION]: rules.exclusion,
    } as Record<string, Rule | undefined>;
    const rule = pg?.code ? byCode[pg.code] : undefined;
    const code = typeof rule === "string" ? rule : pg?.constraint ? rule?.[pg.constraint] : undefined;
    if (code) throw new DomainError(code);
    throw err;
  }
}

// --- Advisory lock ids

/**
 * Advisory lock ids (pg_advisory_lock): one number per thing that must happen one at a time.
 * Here together, so two of them never get the same number.
 */
export const ADVISORY_LOCKS = {
  /** Migrations: web and worker start at the same time. */
  migrations: 4_242_001,
  /** Changing staff roles: the last admin must stay. */
  staffRoles: 4_242_002,
  /** Event slugs: uniqueness spans two tables, no single index can guard it. */
  eventSlug: 4_242_003,
  /** Invites for one address (with hashtext(email) as the second number): one open invite at a time. */
  staffInvites: 4_242_004,
  /** Season slugs: two seasons created at once must not pick the same one. */
  seasonSlug: 4_242_005,
  /** Subscription slugs: the same. */
  subscriptionSlug: 4_242_007,
  /** The web process: rate limits, hold trackers and the realtime fan-out live in its memory, so only one may run (session lock, not xact). */
  webProcess: 4_242_006,
  /** One sale at the desk (with hashtext of its secret): a repeated request waits for the first. */
  boxOfficeSale: 4_242_008,
} as const;
