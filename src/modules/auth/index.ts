import { betterAuth } from "better-auth";
import {
  COOKIE_PREFIX,
  isSessionTooOld,
  RESET_LINK_MINUTES,
  rolePermissions,
  SESSION_IDLE_SECONDS,
  type StaffRole,
  TRUST_DEVICE_DAYS,
} from "@/core/security/permissions";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, PRODUCT_NAME } from "@/core/constants";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import { nextCookies } from "better-auth/next-js";
import { twoFactor } from "better-auth/plugins";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { env, type Env } from "@/env";
import { logger } from "@/server/logger";
import {
  auditActionFor,
  forgetTrustedDevices,
  recordAccountEvent,
  sendPasswordChangedMail,
  sendPasswordResetMail,
  sendSecurityNotice,
  signInAttempts,
  signOutOtherSessions,
} from "./hooks";
import { dashboardSso, recordSsoSecondStep, SSO_CONSUME_PATH } from "./sso";
import { userActor } from "@/modules/audit/actor";
import { alertAdminsTwoFactorOff } from "@/modules/staff/alerts";
import { processState } from "@/server/process-state";
import { eq } from "drizzle-orm";

// Logins for staff (design doc 02 §2.6). Buyers never get an account.

/** How long "trust this device" skips the second step (Better Auth's default: 30 days). */
const TRUST_DEVICE_SECONDS = TRUST_DEVICE_DAYS * 24 * 60 * 60;

/** Better Auth endpoints that ask a signed-in person for their password again. */
const PASSWORD_CHECKS: readonly string[] = [
  "/change-password",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/generate-backup-codes",
];

function createAuth() {
  const config = env();
  return betterAuth({
    baseURL: config.APP_URL,
    // Through pino, with LOG_LEVEL, like the rest of the app.
    logger: {
      level: "info",
      log: (level, message, ...args) => logger[level]({ args: args.length ? args : undefined }, `[better-auth] ${message}`),
    },
    secret: config.BETTER_AUTH_SECRET,
    trustedOrigins: (request) => trustedOriginsFor(request, config),
    database: drizzleAdapter(db(), {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        twoFactor: schema.twoFactor,
      },
    }),
    advanced: {
      // Ids come from the database (uuidv7()), like every other table.
      database: { generateId: false },
      // Follows the URL people actually use, not NODE_ENV: https → __Secure- cookies.
      useSecureCookies: new URL(config.APP_URL).protocol === "https:",
      cookiePrefix: COOKIE_PREFIX,
      // Rate limits per client IP from X-Forwarded-For, written by the reverse proxy; when
      // there are several, these addresses are skipped (src/server/http.ts).
      ipAddress: { trustedProxies: config.TRUSTED_PROXIES },
      // Better Auth skips its origin (CSRF) check when it thinks it runs in tests, which it
      // also guesses from the test runner: always on, so the tests cover it.
      disableOriginCheck: false,
    },
    // Better Auth would only do this in production; also in development, so a missing
    // NODE_ENV never turns it off. Tests sign in many times in a row.
    rateLimit: { enabled: config.NODE_ENV !== "test" },
    // Our own PATCH /api/v1/me changes the name (with its rules); the generic Better Auth
    // endpoint would bypass them and accept fields like `image`. The other two are not used here and say whether a
    // password is right without counting the wrong ones (PASSWORD_CHECKS).
    disabledPaths: ["/update-user", "/verify-password", "/two-factor/get-totp-uri"],
    // Sliding: each day of use extends it. the session check below also ends sessions
    // after an absolute maximum (SESSION_MAX_SECONDS).
    session: {
      expiresIn: SESSION_IDLE_SECONDS,
      updateAge: 60 * 60 * 24,
    },
    user: {
      additionalFields: {
        locale: { type: "string", required: false, input: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      // Accounts are only created by us (src/modules/staff/index.ts), never by sign-up.
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      // Password reset (src/modules/auth/hooks.ts). The link points to our own page,
      // which posts the token back to /api/auth/reset-password.
      resetPasswordTokenExpiresIn: RESET_LINK_MINUTES * 60,
      revokeSessionsOnPasswordReset: true,
      // Not awaited: the answer must take as long for an unknown address as for a known
      // one. sendPasswordResetMail never throws.
      sendResetPassword: async ({ user, token }, request) => void sendPasswordResetMail(user, token, request),
      onPasswordReset: async ({ user }, request) => {
        signInAttempts.passwordReset(user.email);
        await forgetTrustedDevices(user.id);
        await recordAccountEvent("account.password_reset", user, request?.headers);
        await sendPasswordChangedMail(user, request);
      },
    },
    // Reset tokens are stored hashed: a database dump gives no working links.
    verification: { storeIdentifier: "hashed" },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Too many wrong passwords for this account from this network, or from all of them together (hooks.ts):
        // at sign-in, and where a signed-in person types theirs again (a stolen session must not guess it).
        const email =
          ctx.path === "/sign-in/email"
            ? ctx.body?.email
            : PASSWORD_CHECKS.includes(ctx.path)
              ? (await getSessionFromCtx(ctx))?.user.email
              : undefined;
        if (email !== undefined && signInAttempts.isBlocked(email, ctx.request?.headers ?? ctx.headers)) {
          throw new APIError("TOO_MANY_REQUESTS", {
            message: "Too many wrong passwords for this account. Try again later.",
            code: "ACCOUNT_LOCKED",
          });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const returned = ctx.context.returned;
        if (ctx.path === "/sign-in/email") {
          if (!(returned instanceof APIError)) signInAttempts.succeeded(ctx.body?.email, ctx.request?.headers ?? ctx.headers);
          else if (returned.statusCode === 401) signInAttempts.failed(ctx.body?.email, ctx.request?.headers ?? ctx.headers);
          // Better Auth read the user before the (slow) password check: 2FA may have gone on since, and then
          // this session skipped the second step. Read it again now that the session exists.
          const signedIn = ctx.context.newSession;
          if (signedIn && !signedIn.user.twoFactorEnabled) {
            const [now] = await db()
              .select({ on: schema.user.twoFactorEnabled })
              .from(schema.user)
              .where(eq(schema.user.id, signedIn.user.id));
            if (now?.on) {
              await db().delete(schema.session).where(eq(schema.session.id, signedIn.session.id));
              deleteSessionCookie(ctx);
              throw new APIError("UNAUTHORIZED", { message: "Sign in again.", code: "TWO_FACTOR_CHANGED" });
            }
          }
        }
        if (PASSWORD_CHECKS.includes(ctx.path) && returned instanceof APIError && returned.body?.code === "INVALID_PASSWORD") {
          const session = ctx.context.session ?? (await getSessionFromCtx(ctx));
          if (session) signInAttempts.failed(session.user.email, ctx.request?.headers ?? ctx.headers);
        }
        if (returned instanceof APIError) return;
        await recordSsoSecondStep(ctx);
        const user = ctx.context.session?.user;
        if (!user) return;
        const action = auditActionFor(ctx.path, user);
        if (action) await recordAccountEvent(action, user, ctx.request?.headers ?? ctx.headers);
        switch (action) {
          // Changing the password on the account page: tell the owner, like after a reset.
          case "account.password_change":
            await forgetTrustedDevices(user.id);
            await sendPasswordChangedMail(user, ctx.request);
            break;
          // Whoever was signed in elsewhere before has not passed the second step.
          case "account.2fa_enable":
            await signOutOtherSessions(user.id, ctx.context.newSession?.session.token ?? ctx.context.session?.session.token);
            await forgetTrustedDevices(user.id);
            await sendSecurityNotice(user, "twoFactorEnabled", ctx.request);
            break;
          case "account.2fa_disable":
            await forgetTrustedDevices(user.id);
            await sendSecurityNotice(user, "twoFactorDisabled", ctx.request);
            await alertAdminsTwoFactorOff(userActor(user, ctx.request?.headers ?? ctx.headers));
            break;
          case "account.2fa_backup_codes":
            await sendSecurityNotice(user, "backupCodes", ctx.request);
            break;
        }
      }),
    },
    plugins: [
      // Optional 2FA with an authenticator app + backup codes (design doc 02 §2.6). The secret
      // and backup codes are stored encrypted in two_factor.
      twoFactor({ issuer: PRODUCT_NAME, trustDeviceMaxAge: TRUST_DEVICE_SECONDS }),
      // Open beheer from the dashboard (off without DASHBOARD_PUBLIC_KEY): src/modules/auth/sso.ts.
      dashboardSso(),
      // Must be last. Keeps session refreshes consistent when server components read the
      // session (they cannot set cookies); we use no server actions (design doc 02 §2.20).
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * The dashboard's origin only where its "Open beheer" button posts (src/modules/auth/sso.ts): script on the dashboard must not
 * reach the rest of the instance with the session of someone signed in here.
 */
function trustedOriginsFor(request: Request | undefined, config: Env): string[] {
  const sso = config.DASHBOARD_ORIGIN && config.DASHBOARD_PUBLIC_KEY && request && new URL(request.url).pathname === SSO_CONSUME_PATH;
  return sso ? [...config.TRUSTED_ORIGINS, config.DASHBOARD_ORIGIN!] : config.TRUSTED_ORIGINS;
}

// Created lazily so that importing this module never needs the environment (build time).
const state = processState("auth", () => ({ auth: undefined as Auth | undefined }));

export function auth(): Auth {
  state.auth ??= createAuth();
  return state.auth;
}

export interface StaffSession {
  user: { id: string; name: string; email: string };
  role: StaffRole;
  twoFactorEnabled: boolean;
}

/** A session whose role may be missing: signed in, but not (anymore) staff. */
export type LoadedSession = Omit<StaffSession, "role"> & { role: StaffRole | null };

/**
 * The signed-in user and their staff role, from the request headers (session cookie).
 * `role: null` = signed in, but no admin access. Shared by admin pages and the API.
 */
export async function loadStaffSession(headers: Headers): Promise<LoadedSession | null> {
  const session = await auth().api.getSession({ headers });
  if (!session) return null;
  if (isSessionTooOld(session.session.createdAt)) {
    await db().delete(schema.session).where(eq(schema.session.id, session.session.id));
    return null;
  }
  const [row] = await db()
    .select({ role: schema.role })
    .from(schema.staff)
    .innerJoin(schema.role, eq(schema.role.id, schema.staff.roleId))
    .where(eq(schema.staff.userId, session.user.id));
  const { id, name, email } = session.user;
  const role = row
    ? { id: row.role.id, key: row.role.key, name: row.role.name, permissions: rolePermissions(row.role.key, row.role.permissions) }
    : null;
  return { user: { id, name, email }, role, twoFactorEnabled: !!session.user.twoFactorEnabled };
}

/** Whether a reset link still works, so the page can say so before the user types a password. */
export async function isResetTokenValid(token: string): Promise<boolean> {
  const ctx = await auth().$context;
  const verification = await ctx.internalAdapter.findVerificationValue(`reset-password:${token}`);
  return !!verification && verification.expiresAt > new Date();
}
