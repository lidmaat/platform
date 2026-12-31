import { and, eq, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { ssoTokenUse, staff, user } from "@/db/schema";
import { env } from "@/env";
import { recordAccountEvent } from "./hooks";
import { parsePublicKeys, verifySsoToken, type SsoFailure } from "./sso-token";
import { createAuthEndpoint, type createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { deleteSessionCookie, setSessionCookie } from "better-auth/cookies";
import { generateRandomString } from "better-auth/crypto";
import { z } from "zod";
import { ROUTES } from "@/core/constants";
import { logger } from "@/server/logger";

// What happens with a token from the dashboard: check it, burn its jti, find the staff member. The session itself is made by the
// Better Auth endpoint below.

export type SsoRefusal = SsoFailure | "off" | "replayed" | "not_staff";

export type SsoUser = { id: string; name: string; email: string };

/**
 * Takes a token and gives the staff member to sign in. Only someone who already has access to this instance (a staff member
 * with that verified address) gets in, with the role they already have here: the token never gives a role. It only stands in for
 * the password: with `needsCode` the second step comes after it. The jti is burned before anything else is looked at, so a
 * refused token cannot be tried again either.
 */
async function consumeSsoToken(token: string, now = new Date()): Promise<{ user: SsoUser; needsCode: boolean } | { refused: SsoRefusal }> {
  const { DASHBOARD_PUBLIC_KEY, DASHBOARD_ORIGIN, APP_URL } = env();
  if (!DASHBOARD_PUBLIC_KEY || !DASHBOARD_ORIGIN) return { refused: "off" };
  const checked = verifySsoToken(token, {
    keys: parsePublicKeys(DASHBOARD_PUBLIC_KEY),
    issuer: DASHBOARD_ORIGIN,
    audience: new URL(APP_URL).origin,
    now: Math.floor(now.getTime() / 1000),
  });
  if (!checked.ok) return { refused: checked.reason };
  const { claims } = checked;

  const burned = await db()
    .insert(ssoTokenUse)
    .values({ jti: claims.jti, expiresAt: new Date(claims.exp * 1000) })
    .onConflictDoNothing()
    .returning({ jti: ssoTokenUse.jti });
  if (burned.length === 0) return { refused: "replayed" };
  // Rows of tokens that have expired anyway.
  await db()
    .delete(ssoTokenUse)
    .where(lt(ssoTokenUse.expiresAt, new Date(now.getTime() - 60_000)));

  const [row] = await db()
    .select({ id: user.id, name: user.name, email: user.email, twoFactorEnabled: user.twoFactorEnabled })
    .from(user)
    .innerJoin(staff, eq(staff.userId, user.id))
    .where(and(eq(sql`lower(${user.email})`, claims.sub.toLowerCase()), eq(user.emailVerified, true)));
  if (!row) return { refused: "not_staff" };
  return { user: { id: row.id, name: row.name, email: row.email }, needsCode: !!row.twoFactorEnabled };
}

// The names and time of Better Auth's own second step (its two-factor plugin, which only starts it after a password).
const TWO_FACTOR_COOKIE = "two_factor";
const TWO_FACTOR_SECONDS = 10 * 60;
const TWO_FACTOR_PATHS: readonly string[] = ["/two-factor/verify-totp", "/two-factor/verify-backup-code"];
/** Marks a second step that a token started, for the activity log. */
const startedBySso = (challenge: string) => `sso-${challenge}`;

type AuthContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** Starts the second step as after a right password, without a session: the code screen (`?step=code`) makes that. */
async function startSecondStep(ctx: AuthContext, userId: string): Promise<void> {
  const { internalAdapter, secret, createAuthCookie } = ctx.context;
  const challenge = `2fa-${generateRandomString(20)}`;
  const expiresAt = new Date(Date.now() + TWO_FACTOR_SECONDS * 1000);
  await internalAdapter.createVerificationValue({ identifier: challenge, value: userId, expiresAt });
  await internalAdapter.createVerificationValue({ identifier: `2fa-attempts-${challenge}`, value: "0", expiresAt });
  await internalAdapter.createVerificationValue({ identifier: startedBySso(challenge), value: userId, expiresAt });
  const cookie = createAuthCookie(TWO_FACTOR_COOKIE, { maxAge: TWO_FACTOR_SECONDS });
  await ctx.setSignedCookie(cookie.name, challenge, secret, cookie.attributes);
}

/** After a right code: a sign-in that began with a token goes in the activity log, like one without a second step. */
export async function recordSsoSecondStep(ctx: AuthContext): Promise<void> {
  const user = ctx.context.newSession?.user;
  if (!user || !TWO_FACTOR_PATHS.includes(ctx.path)) return;
  const challenge = await ctx.getSignedCookie(ctx.context.createAuthCookie(TWO_FACTOR_COOKIE).name, ctx.context.secret);
  if (!challenge || !(await ctx.context.internalAdapter.consumeVerificationValue(startedBySso(challenge)))) return;
  await recordAccountEvent("account.sso_sign_in", user, ctx.request?.headers ?? ctx.headers);
}

// POST /api/auth/sso/consume: the dashboard's "open beheer" button posts a form here (the token is in the body, never in a
// URL). A good token gives a normal staff session, goes in the activity log and goes to the dashboard; with two-factor
// authentication on it goes to the code screen first. Anything else goes to the
// login page with `?sso=failed`, which says that it did not work but not why (the reason is in our log). The origin of the
// dashboard is a trusted origin for this path only (src/modules/auth/index.ts).

export const SSO_CONSUME_PATH = "/api/auth/sso/consume";

export const dashboardSso = () => ({
  id: "dashboard-sso",
  endpoints: {
    consumeDashboardSso: createAuthEndpoint(
      "/sso/consume",
      {
        method: "POST",
        body: z.object({ token: z.string().max(2048) }),
        metadata: { allowedMediaTypes: ["application/x-www-form-urlencoded", "application/json"] },
      },
      async (ctx) => {
        const base = env().APP_URL;
        const refused = `${base}${ROUTES.login}?sso=failed`;
        const result = await consumeSsoToken(ctx.body.token);
        if ("refused" in result) {
          logger.warn({ reason: result.refused }, "dashboard single sign-on refused");
          throw ctx.redirect(refused);
        }
        if (result.needsCode) {
          // Somebody else signed in here would otherwise stay so: the code screen is only for who has no session.
          const current = await getSessionFromCtx(ctx);
          if (current?.user.id !== result.user.id) deleteSessionCookie(ctx);
          await startSecondStep(ctx, result.user.id);
          throw ctx.redirect(`${base}${ROUTES.login}?step=code`);
        }
        const session = await ctx.context.internalAdapter.createSession(result.user.id);
        const found = await ctx.context.internalAdapter.findUserById(result.user.id);
        if (!found) throw ctx.redirect(refused);
        await setSessionCookie(ctx, { session, user: found });
        await recordAccountEvent("account.sso_sign_in", result.user, ctx.request?.headers ?? ctx.headers);
        logger.info({ userId: result.user.id }, "signed in through the dashboard");
        throw ctx.redirect(`${base}${ROUTES.dashboard}`);
      },
    ),
  },
});
