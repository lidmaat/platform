import { and, eq, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { ssoTokenUse, staff, user } from "@/db/schema";
import { env } from "@/env";
import { recordAccountEvent } from "./hooks";
import { parsePublicKeys, verifySsoToken, type SsoFailure } from "./sso-token";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { ROUTES } from "@/core/constants";
import { logger } from "@/server/logger";

// What happens with a token from the dashboard: check it, burn its jti, find the staff member. The session itself is made by the
// Better Auth endpoint below.

export type SsoRefusal = SsoFailure | "off" | "replayed" | "not_staff" | "two_factor";

export type SsoUser = { id: string; name: string; email: string };

/**
 * Takes a token and gives the staff member to sign in. Only someone who already has access to this instance (a staff member
 * with that verified address) gets in, with the role they already have here: the token never gives a role. Staff with two-factor
 * authentication on sign in the normal way, so single sign-on is never a way around the second step. The jti is burned before
 * anything else is looked at, so a refused token cannot be tried again either.
 */
async function consumeSsoToken(token: string, now = new Date()): Promise<{ user: SsoUser } | { refused: SsoRefusal }> {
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
  if (row.twoFactorEnabled) return { refused: "two_factor" };
  return { user: { id: row.id, name: row.name, email: row.email } };
}

// POST /api/auth/sso/consume: the dashboard's "open beheer" button posts a form here (the token is in the body, never in a
// URL). A good token gives a normal staff session, goes in the activity log and goes to the dashboard; anything else goes to the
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
