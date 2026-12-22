import { DomainError } from "@/core/errors";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { normalizeEmail } from "@/core/text";
import { offeredLocales } from "@/core/locale";
import { recordAudit } from "@/modules/audit";
import { createStaffAccount, hashStaffPassword } from "@/modules/staff";
import { ensureStartingRoles, findRoleByKey } from "@/modules/staff/roles";
import { snapshot } from "@/core/audit";
import type { Locale } from "@/core/locale";
import { createRateLimiter } from "@/core/security/throttle";
import { ADMIN_ROLE, formatSetupCode, normalizeSetupCode } from "@/core/security/permissions";
import { db } from "@/db";
import { eq } from "drizzle-orm";
import { organization, setupCode } from "@/db/schema";
import { env } from "@/env";
import { logger } from "@/server/logger";
import { connectableProviders, saveProvider } from "@/modules/payments";
import type { PaymentMode } from "@/core/payments";
import { processState } from "@/server/process-state";

// First start of an instance: /setup creates the organization and the first admin.
// It is protected by SETUP_TOKEN from the environment, or else by a code that the server
// prints to its log at startup (design doc 02 §2.16).

// The code this process generated, to print it. Every process prints its own; the database
// holds the hashes of all of them, so each works on every process.
const state = processState("setup", () => ({ code: undefined as string | undefined }));

const hashCode = (code: string) => createHash("sha256").update(normalizeSetupCode(code)).digest("hex");

/** The instance is set up once the organization row exists. */
export async function isSetUp(): Promise<boolean> {
  const rows = await db().select({ id: organization.id }).from(organization).limit(1);
  return rows.length > 0;
}

/** Where the expected code comes from, or null when there is none (setup impossible). */
export async function setupCodeSource(): Promise<"env" | "log" | null> {
  if (env().SETUP_TOKEN) return "env";
  const [row] = await db().select({ hash: setupCode.codeHash }).from(setupCode).limit(1);
  return row ? "log" : null;
}

/** This process's one-time code (made on the first call); null when SETUP_TOKEN is used. */
export async function ensureSetupCode(): Promise<string | null> {
  if (env().SETUP_TOKEN) return null;
  state.code ??= formatSetupCode(randomBytes(32));
  await db()
    .insert(setupCode)
    .values({ codeHash: hashCode(state.code) })
    .onConflictDoNothing();
  return state.code;
}

/** For tests: forgets this process's code and the stored one, as on a server that just started. */
export async function forgetSetupCode(): Promise<void> {
  state.code = undefined;
  await db().delete(setupCode);
}

/** A SETUP_TOKEN shorter than this gets a warning (env.ts accepts 16 for existing installs). */
const RECOMMENDED_SETUP_TOKEN_LENGTH = 32;

/** Called at startup (src/server/startup.ts). Logs how to finish setup when the instance is new. */
export async function announceSetup(): Promise<void> {
  const token = env().SETUP_TOKEN;
  if (await isSetUp()) {
    // Setup works once; the token only waits to leak from an old .env.
    if (token) logger.info("SETUP_TOKEN is set but the instance is set up already: you can remove it.");
    return;
  }
  if (token && token.length < RECOMMENDED_SETUP_TOKEN_LENGTH) {
    // Anyone who reaches /setup first can guess at it.
    logger.warn(`SETUP_TOKEN is short: use at least ${RECOMMENDED_SETUP_TOKEN_LENGTH} random characters (openssl rand -base64 24).`);
  }
  const url = `${env().APP_URL}/setup`;
  const code = await ensureSetupCode();
  if (!code) {
    logger.warn(`Not set up yet. Open ${url} and enter SETUP_TOKEN.`);
    return;
  }
  logger.warn(`Not set up yet. Open ${url} and enter this setup code: ${code}`);
}

// Wrong codes per client IP (src/server/http.ts), so nobody can lock others out of
// setup. Guessing is hopeless anyway: the code has ~79 random bits, SETUP_TOKEN 16+ chars.
// Requests without a known IP share one counter.
const attempts = processState("setup.attempts", () => createRateLimiter({ limit: 10, windowMs: 15 * 60 * 1000 }));
const key = (ip: string | undefined) => ip ?? "unknown";

export const setupAttempts = {
  isBlocked: (ip: string | undefined) => attempts.isBlocked(key(ip)),
  fail: (ip: string | undefined) => attempts.hit(key(ip)),
};

export async function checkSetupCode(input: string): Promise<boolean> {
  const token = env().SETUP_TOKEN;
  if (token) {
    // Compared as typed, in constant time.
    const hash = (s: string) => createHash("sha256").update(s).digest();
    return timingSafeEqual(hash(input.trim()), hash(token));
  }
  // A generated code ignores case and dashes; looked up by its hash.
  const [row] = await db()
    .select({ hash: setupCode.codeHash })
    .from(setupCode)
    .where(eq(setupCode.codeHash, hashCode(input)));
  return !!row;
}

/** Creates the organization and the first admin in one transaction. */
export async function completeSetup(input: {
  organizationName: string;
  defaultLocale: Locale;
  /** Asked for; the default language is always among them. Everything when left out. */
  enabledLocales?: Locale[];
  admin: { name: string; email: string; password: string };
  /** Optional: connect a payment provider right away (it can also be done later in Settings). */
  payment?: { provider: string; mode: PaymentMode; settings: Record<string, string> };
  ip: string | null;
}): Promise<{ adminUserId: string }> {
  // Checked first, so a typo in a key does not leave a half-finished setup: the form just asks again.
  if (input.payment) {
    const { provider: id, mode, settings } = input.payment;
    const provider = connectableProviders().find((p) => p.id === id);
    if (!provider) throw new DomainError("payment_provider_not_found");
    const unknown = Object.keys(settings).filter((key) => !provider.settings.some((s) => s.key === key));
    if (unknown.length > 0)
      throw new DomainError(
        "invalid_request",
        unknown.map((key) => ({ path: `payment.settings.${key}`, message: "unknown setting" })),
      );
    const problem = provider.checkConfig(mode, Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, v.trim()])));
    if (problem)
      throw new DomainError("payment_provider_incomplete", [{ path: `payment.settings.${problem.setting}`, message: problem.reason }]);
  }
  const enabledLocales = offeredLocales(input.defaultLocale, input.enabledLocales);
  const passwordHash = await hashStaffPassword(input.admin.password);
  const result = await db().transaction(async (tx) => {
    // The organization table holds at most one row (primary key `true`), so when two
    // people submit at the same time, only one insert wins.
    const created = await tx
      .insert(organization)
      .values({
        name: input.organizationName.trim(),
        defaultLocale: input.defaultLocale,
        enabledLocales,
      })
      .onConflictDoNothing()
      .returning({ id: organization.id });
    if (created.length === 0) throw new DomainError("already_set_up");
    await tx.delete(setupCode);

    // The migration made them; a database restored without them gets them back here.
    await ensureStartingRoles(tx);
    const admin = await findRoleByKey(ADMIN_ROLE, tx);
    const { userId } = await createStaffAccount(
      { email: input.admin.email, name: input.admin.name, passwordHash, roleId: admin.id, owner: true },
      tx,
    );
    await recordAudit(
      tx,
      { type: "user", userId, name: input.admin.name, ip: input.ip },
      {
        action: "organization.setup",
        entityType: "organization",
        changes: snapshot({
          name: input.organizationName.trim(),
          defaultLocale: input.defaultLocale,
          enabledLocales,
          adminEmail: normalizeEmail(input.admin.email),
        }),
      },
    );
    return { adminUserId: userId };
  });
  state.code = undefined;
  if (input.payment) {
    try {
      await saveProvider(
        input.payment.provider,
        { mode: input.payment.mode, enabled: true, settings: input.payment.settings },
        { type: "user", userId: result.adminUserId, name: input.admin.name, ip: input.ip },
      );
    } catch (error) {
      // The instance is set up by now; the admin can connect the provider in Settings.
      logger.warn({ err: error }, "Setup: the payment provider could not be saved; connect it in Settings, Payments.");
    }
  }
  return result;
}
