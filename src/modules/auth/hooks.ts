import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { normalizeEmail } from "@/core/text";
import { RESET_LINK_MINUTES } from "@/core/security/permissions";
import { createRateLimiter, MAX_KEYS } from "@/core/security/throttle";
import { db, type Reader } from "@/db";
import { session, staff, staffInvite, user as userTable, verification } from "@/db/schema";
import { logger } from "@/server/logger";
import { processState } from "@/server/process-state";
import { queueEmail } from "@/modules/mail/send";
import { type SECURITY_CHANGES } from "@/modules/mail/templates";
import { getRegional } from "@/modules/organization";
import { LOCALE_COOKIE, negotiateLocale, type Locale } from "@/core/locale";
import { env } from "@/env";
import { limitKey } from "@/server/http";
import { recordAudit } from "@/modules/audit";
import { userActor } from "@/modules/audit/actor";
import { type AuditAction } from "@/core/audit";

// Rules around a login that Better Auth does not have itself.
// Used from the hooks in src/modules/auth/index.ts and from src/modules/staff/index.ts.

/**
 * Wrong passwords per account, next to Better Auth's limit per IP (design doc 02 §2.6). Per account and network, so a
 * stranger who types wrong passwords for an admin only locks out themselves; per account in total, at a higher
 * ceiling, so guessing one admin's password from many addresses stops too. In memory, per process (design doc 02 §2.13).
 */
export const SIGN_IN_LIMIT = { perNetwork: 10, perAccount: 100, windowMs: 15 * 60 * 1000 };
const wrongPerNetwork = processState("auth.wrong-passwords.per-network", () =>
  createRateLimiter({ limit: SIGN_IN_LIMIT.perNetwork, windowMs: SIGN_IN_LIMIT.windowMs }),
);
const wrongPerAccount = processState("auth.wrong-passwords.per-account", () =>
  createRateLimiter({ limit: SIGN_IN_LIMIT.perAccount, windowMs: SIGN_IN_LIMIT.windowMs }),
);
const accountKey = (email: unknown) => (typeof email === "string" ? normalizeEmail(email) : "");
const networkKey = (email: unknown, headers: Headers | undefined) =>
  `${accountKey(email)}|${headers ? limitKey(headers, env().TRUSTED_PROXIES) : "unknown"}`;

/**
 * The networks each account signed in from lately. Strangers can use up the per-account ceiling from many
 * networks; the owner on a network they used before is then still let in (the per-network limit still holds there).
 */
export const KNOWN_NETWORK_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_KNOWN_PER_ACCOUNT = 10;
const knownNetworks = processState("auth.known-networks", () => new Map<string, Map<string, number>>());

function isKnown(email: unknown, headers: Headers | undefined): boolean {
  const seen = knownNetworks.get(accountKey(email))?.get(networkKey(email, headers));
  return seen !== undefined && Date.now() - seen < KNOWN_NETWORK_MS;
}

function remember(email: unknown, headers: Headers | undefined) {
  const account = accountKey(email);
  const networks = knownNetworks.get(account) ?? new Map<string, number>();
  const key = networkKey(email, headers);
  networks.delete(key);
  networks.set(key, Date.now());
  // The least recently used go first: per account, and accounts as a whole (like the rate limits).
  if (networks.size > MAX_KNOWN_PER_ACCOUNT) networks.delete(networks.keys().next().value!);
  knownNetworks.delete(account);
  knownNetworks.set(account, networks);
  if (knownNetworks.size > MAX_KEYS) knownNetworks.delete(knownNetworks.keys().next().value!);
}

export const signInAttempts = {
  isBlocked: (email: unknown, headers: Headers | undefined) =>
    wrongPerNetwork.isBlocked(networkKey(email, headers)) || (wrongPerAccount.isBlocked(accountKey(email)) && !isKnown(email, headers)),
  failed: (email: unknown, headers: Headers | undefined) => {
    wrongPerNetwork.hit(networkKey(email, headers));
    wrongPerAccount.hit(accountKey(email));
  },
  succeeded: (email: unknown, headers: Headers | undefined) => {
    wrongPerNetwork.reset(networkKey(email, headers));
    wrongPerAccount.reset(accountKey(email));
    remember(email, headers);
  },
  /** A new password from a reset link: whatever strangers counted against the old one is over. */
  passwordReset: (email: unknown) => wrongPerAccount.reset(accountKey(email)),
};

/**
 * Forgets the devices someone chose to trust for 2FA, and any open reset link: Better Auth
 * keeps both in `verification` with the user id as value. After a password change, a 2FA
 * change or losing access, a trusted device must ask for the second step again.
 */
export async function forgetTrustedDevices(userId: string, tx: Reader = db()): Promise<void> {
  await tx.delete(verification).where(eq(verification.value, userId));
}

/** Signs someone out everywhere except in the session that made the change. */
export async function signOutOtherSessions(userId: string, keepToken: string | undefined): Promise<void> {
  await db()
    .delete(session)
    .where(keepToken ? and(eq(session.userId, userId), ne(session.token, keepToken)) : eq(session.userId, userId));
}

/** Tells the owner of the account about a change to its security. Never throws. */
export async function sendSecurityNotice(user: MailUser, change: (typeof SECURITY_CHANGES)[number], request?: Request): Promise<void> {
  try {
    await queueEmail({
      to: user.email,
      userId: user.id,
      template: "securityNotice",
      locale: await mailLocale(user, request),
      data: { name: user.name, change },
    });
  } catch (err) {
    logger.error({ err, change }, "security notice: mail not queued");
  }
}

// Password reset by mail (design doc 02 §2.6). Better Auth makes and checks the token
// (src/modules/auth/index.ts); this module only decides whether and in which language to mail.

// Better Auth limits requests per IP; these cap the mails per address. Per address and IP
// first, so one stranger asking over and over cannot use up the owner's own requests;
// per address in total, so nobody floods an inbox from many IPs.
const HOUR = 60 * 60 * 1000;
const perAddressAndIp = processState("password-reset.per-address-ip", () => createRateLimiter({ limit: 3, windowMs: HOUR }));
const perAddress = processState("password-reset.per-address", () => createRateLimiter({ limit: 10, windowMs: HOUR }));

export type MailUser = { id?: string; email: string; name: string; locale?: Locale | null };

/** Queues the reset mail. Never throws: the answer must not reveal whether the address exists. */
export async function sendPasswordResetMail(user: MailUser, token: string, request?: Request): Promise<void> {
  const key = normalizeEmail(user.email);
  // A login without access (removed staff) has no use for a new password, unless it was
  // invited again: accepting needs signing in.
  if (!(await hasAccessOrInvite(key))) {
    logger.info("password reset: login without access or open invite, no mail sent");
    return;
  }
  const keyWithIp = `${key}|${request ? limitKey(request.headers, env().TRUSTED_PROXIES) : "unknown"}`;
  if (perAddressAndIp.isBlocked(keyWithIp) || perAddress.isBlocked(key)) {
    logger.warn("password reset: too many requests for one address, no mail sent");
    return;
  }
  perAddressAndIp.hit(keyWithIp);
  perAddress.hit(key);
  try {
    await queueEmail({
      to: user.email,
      userId: user.id,
      template: "passwordReset",
      locale: await mailLocale(user, request),
      data: { name: user.name, token, minutes: RESET_LINK_MINUTES },
    });
  } catch (err) {
    logger.error({ err }, "password reset: mail not queued");
  }
}

/** Tells the owner their password changed, so a reset they did not ask for gets noticed. */
export async function sendPasswordChangedMail(user: MailUser, request?: Request): Promise<void> {
  try {
    await queueEmail({
      to: user.email,
      userId: user.id,
      template: "passwordChanged",
      locale: await mailLocale(user, request),
      data: { name: user.name },
    });
  } catch (err) {
    logger.error({ err }, "password changed: mail not queued");
  }
}

async function hasAccessOrInvite(email: string): Promise<boolean> {
  const [member] = await db()
    .select({ id: staff.id })
    .from(staff)
    .innerJoin(userTable, eq(userTable.id, staff.userId))
    .where(eq(userTable.email, email));
  if (member) return true;
  const [invite] = await db()
    .select({ id: staffInvite.id })
    .from(staffInvite)
    .where(
      and(
        eq(sql`lower(${staffInvite.email})`, email),
        isNull(staffInvite.acceptedAt),
        isNull(staffInvite.revokedAt),
        gt(staffInvite.expiresAt, sql`now()`),
      ),
    );
  return !!invite;
}

/** The user's own language, else the one they are browsing in, limited to what the organization offers. */
export async function mailLocale(user: MailUser, request?: Request): Promise<Locale> {
  const org = await getRegional();
  return negotiateLocale({
    cookie: user.locale ?? readCookie(request?.headers.get("cookie"), LOCALE_COOKIE),
    acceptLanguage: request?.headers.get("accept-language"),
    enabled: org.enabledLocales,
    fallback: org.defaultLocale,
  });
}

function readCookie(header: string | null | undefined, name: string): string | undefined {
  for (const part of header?.split(";") ?? []) {
    const [key, ...value] = part.trim().split("=");
    if (key !== name) continue;
    try {
      return decodeURIComponent(value.join("="));
    } catch {
      return undefined; // malformed cookie: fall back to the browser language
    }
  }
  return undefined;
}

// Audit rows for what happens through Better Auth's own endpoints (design doc 03 §audit_log).
// Signing in is not logged here: sessions keep that.

type HookUser = { id: string; name: string; email: string; twoFactorEnabled?: boolean | null };

/** After a successful Better Auth request: the action to log for this path, if any. */
export function auditActionFor(path: string, user: HookUser): AuditAction | null {
  switch (path) {
    case "/change-password":
      return "account.password_change";
    case "/two-factor/disable":
      return "account.2fa_disable";
    case "/two-factor/generate-backup-codes":
      return "account.2fa_backup_codes";
    // Also used for the second step of signing in, but then there is no session yet.
    // `user` is the session from before the request: not enabled yet = turning it on.
    case "/two-factor/verify-totp":
      return user.twoFactorEnabled ? null : "account.2fa_enable";
    default:
      return null;
  }
}

/** Records an account event. Never throws: the request itself already succeeded. */
export async function recordAccountEvent(action: AuditAction, user: HookUser, headers: Headers | undefined): Promise<void> {
  try {
    await recordAudit(db(), userActor(user, headers), {
      action,
      entityType: "user",
      entityId: user.id,
      entityLabel: user.email,
    });
  } catch (err) {
    logger.error({ err, action }, "could not write audit row");
  }
}
