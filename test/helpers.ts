import { randomBytes } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, vi } from "vitest";
import type { DomainError } from "@/core/errors";
import { recommendsTwoFactor, type StartingRole } from "@/core/security/permissions";
import { ensureStartingRoles, findRoleByKey } from "@/modules/staff/roles";
import { db } from "@/db";
import { order, organization, performanceSeat, staff, user } from "@/db/schema";
import { auth } from "@/modules/auth";
import { createStaffAccount } from "@/modules/staff";
import { processState } from "@/server/process-state";
import { stopQueue } from "@/server/queue";

// What the integration tests share: the database, accounts to sign in with, the API, the
// organization, the queue, the environment and authenticator codes.

// --- Database

/** Empties every app table in this test file's database (migrations stay). */
export async function resetDatabase(): Promise<void> {
  const { rows } = await db().execute<{ name: string }>(
    sql`select quote_ident(tablename) as name from pg_tables where schemaname = 'public'`,
  );
  if (rows.length > 0) await db().execute(sql.raw(`truncate ${rows.map((r) => r.name).join(", ")} restart identity cascade`));
  // Jobs of an earlier test (pg-boss keeps its own schema, installed once per database).
  await db().execute(sql`do $$ begin if to_regclass('pgboss.job') is not null then delete from pgboss.job; end if; end $$`);
  // As after the migrations: the starting roles are there.
  await ensureStartingRoles();
}

/** The organization (a fresh database has none): "De Planken" unless `values` say otherwise. */
export async function seedOrg(values: Partial<typeof organization.$inferInsert> = {}): Promise<void> {
  await db()
    .insert(organization)
    .values({ name: "De Planken", ...values });
}

/** Stops pg-boss when this test file is done, so the process can exit. */
export function stopQueueWhenDone(): void {
  afterAll(stopQueue);
}

// --- Accounts

/** The id of a starting role (`admin`, `board`, ...). */
export const roleIdOf = async (key: StartingRole) => (await findRoleByKey(key)).id;

/** The password of every account made by the test helpers. */
export const PASSWORD = "a-long-enough-password";

/**
 * Creates an account and signs it in through Better Auth. Returns the Cookie header to send
 * with API requests. `role: null` = a login without a staff row (no admin access).
 * A role that must use 2FA has it turned on (after signing in, so no second step), unless
 * `twoFactor: false`. The address is `<role>@test.lidmaat` unless `email` says otherwise.
 */
export async function signInAs(key: StartingRole | null, options: { twoFactor?: boolean; email?: string } = {}): Promise<string> {
  const email = options.email ?? `${key ?? "nobody"}@test.lidmaat`;
  const role = await findRoleByKey(key ?? "scanner");
  const { userId } = await createStaffAccount({ email, name: `Test ${key}`, password: PASSWORD, roleId: role.id });
  if (key === null) await db().delete(staff).where(eq(staff.userId, userId));

  const res = await auth().api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true });
  if (!res.ok) throw new Error(`sign-in failed: ${res.status}`);
  if (key && recommendsTwoFactor(role) && options.twoFactor !== false) {
    await db().update(user).set({ twoFactorEnabled: true }).where(eq(user.id, userId));
  }
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

// --- API

/** The part of a Hono app the tests call. */
type Api = { request: (url: string, init?: RequestInit) => Response | Promise<Response> };

/** A request to `/api/v1${path}` with the Origin of the app, and a JSON body when there is one. */
export function apiCall(
  api: Api,
  method: string,
  path: string,
  options: { cookie?: string; body?: object; headers?: Record<string, string> } = {},
) {
  return api.request(`http://localhost:3000/api/v1${path}`, {
    method,
    headers: {
      origin: "http://localhost:3000",
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...options.headers,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
}

/** The JSON of an answer. */
export const json = async <T = Record<string, unknown>>(res: Response | Promise<Response>) => (await (await res).json()) as T;

/** The basket cookie an answer sets, if any. */
export const cookieOf = (res: Response) => /lidmaat\.cart=[^;]+/.exec(res.headers.get("set-cookie") ?? "")?.[0];

/** The DomainError `p` ends with; fails when it ends well. */
export async function failure(p: Promise<unknown>): Promise<DomainError> {
  try {
    await p;
  } catch (err) {
    return err as DomainError;
  }
  throw new Error("expected a DomainError");
}

// --- Environment

const forgetEnv = () => {
  processState<{ env?: unknown }>("env", () => ({})).env = undefined;
  processState<{ auth?: unknown }>("auth", () => ({})).auth = undefined;
};

/**
 * Runs `fn` with other environment variables. `env()` and `auth()` keep what they read, so
 * both are cleared before and after; the stubs go away when `fn` is done.
 */
export async function withEnv<T>(overrides: Record<string, string>, fn: () => Promise<T> | T): Promise<T> {
  for (const [name, value] of Object.entries(overrides)) vi.stubEnv(name, value);
  forgetEnv();
  try {
    return await fn();
  } finally {
    vi.unstubAllEnvs();
    forgetEnv();
  }
}

/** Like `withEnv`, for every test of the surrounding `describe`: set before its first, undone after its last. */
export function stubEnvForSuite(overrides: Record<string, string>): void {
  beforeAll(() => {
    for (const [name, value] of Object.entries(overrides)) vi.stubEnv(name, value);
    forgetEnv();
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    forgetEnv();
  });
}

// Authenticator codes live in ./totp.ts, which imports nothing of the app, so the end-to-end
// tests can use them too (Playwright cannot load the app's modules).
export { totp, totpSecret } from "./totp";

/**
 * Seats of a performance taken by an order, as if a buyer had them: `held` (a basket, until
 * `holdExpiresAt`) or `sold`. For tests of what other code does around taken seats; holding
 * itself is tested in src/modules/orders.
 */
export async function takeSeats(
  performanceId: string,
  status: "held" | "sold",
  { seatIds, holdExpiresAt = new Date(Date.now() + 10 * 60_000) }: { seatIds?: string[]; holdExpiresAt?: Date } = {},
): Promise<void> {
  const [row] = await db()
    .insert(order)
    .values({
      accessTokenHash: randomBytes(32).toString("hex"),
      status: status === "held" ? "cart" : "confirmed",
      ...(status === "held"
        ? { expiresAt: holdExpiresAt }
        : { buyerFirstName: "Test", buyerLastName: "Koper", buyerEmail: "koper@example.com" }),
    })
    .returning({ id: order.id });
  await db()
    .update(performanceSeat)
    .set({ status, orderId: row!.id, holdExpiresAt: status === "held" ? holdExpiresAt : null })
    .where(
      seatIds
        ? and(eq(performanceSeat.performanceId, performanceId), inArray(performanceSeat.seatId, seatIds))
        : eq(performanceSeat.performanceId, performanceId),
    );
}
