import { and, eq, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { ssoTokenUse, staff, user } from "@/db/schema";
import { env } from "@/env";
import { parsePublicKeys, verifySsoToken, type SsoFailure } from "./sso-token";

// What happens with a token from the dashboard: check it, burn its jti, find the staff member. The session itself is made by the
// Better Auth endpoint in sso-plugin.ts.

export type SsoRefusal = SsoFailure | "off" | "replayed" | "not_staff" | "two_factor";

export type SsoUser = { id: string; name: string; email: string };

/** Whether this instance accepts single sign-on (DASHBOARD_PUBLIC_KEY and DASHBOARD_ORIGIN are set). */
export function ssoEnabled(): boolean {
  const { DASHBOARD_PUBLIC_KEY, DASHBOARD_ORIGIN } = env();
  return Boolean(DASHBOARD_PUBLIC_KEY && DASHBOARD_ORIGIN);
}

/**
 * Takes a token and gives the staff member to sign in. Only someone who already has access to this instance (a staff member
 * with that verified address) gets in, with the role they already have here: the token never gives a role. Staff with two-factor
 * authentication on sign in the normal way, so single sign-on is never a way around the second step. The jti is burned before
 * anything else is looked at, so a refused token cannot be tried again either.
 */
export async function consumeSsoToken(token: string, now = new Date()): Promise<{ user: SsoUser } | { refused: SsoRefusal }> {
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
