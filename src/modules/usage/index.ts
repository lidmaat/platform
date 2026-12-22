import { and, countDistinct, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { order, orderLine, ticket } from "@/db/schema";
import { env } from "@/env";
import { parsePublicKeys } from "@/modules/auth/sso-token";
import { verifyUsageToken } from "./token";

// What the hosted dashboard measures to know which package an organization needs: tickets sold and members, over the last 12 months.
// Only counts, no personal data.

export const USAGE_WINDOW_DAYS = 365;

export type Usage = {
  /** Valid tickets of confirmed orders confirmed in the window. */
  tickets: number;
  /** Different buyers (by e-mail address) who paid a membership fee on a confirmed order in the window. */
  members: number;
  windowDays: number;
  measuredAt: string;
};

export async function measureUsage(now = new Date()): Promise<Usage> {
  const since = new Date(now.getTime() - USAGE_WINDOW_DAYS * 24 * 60 * 60_000);
  const confirmed = and(eq(order.status, "confirmed"), gte(order.confirmedAt, since));
  const [tickets] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(ticket)
    .innerJoin(orderLine, eq(orderLine.id, ticket.orderLineId))
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(and(confirmed, eq(ticket.status, "valid")));
  const [members] = await db()
    .select({ n: countDistinct(sql`lower(${order.buyerEmail})`) })
    .from(orderLine)
    .innerJoin(order, eq(order.id, orderLine.orderId))
    .where(and(confirmed, eq(orderLine.kind, "membership_fee")));
  return { tickets: tickets?.n ?? 0, members: Number(members?.n ?? 0), windowDays: USAGE_WINDOW_DAYS, measuredAt: now.toISOString() };
}

/** Whether the Authorization header holds a good token from the dashboard this instance trusts. False when single sign-on is not set up. */
export function dashboardMayReadUsage(authorization: string | undefined, now = new Date()): boolean {
  const { DASHBOARD_PUBLIC_KEY, DASHBOARD_ORIGIN, APP_URL } = env();
  if (!DASHBOARD_PUBLIC_KEY || !DASHBOARD_ORIGIN) return false;
  const match = /^Bearer (\S+)$/.exec(authorization ?? "");
  if (!match) return false;
  return verifyUsageToken(match[1]!, {
    keys: parsePublicKeys(DASHBOARD_PUBLIC_KEY),
    issuer: DASHBOARD_ORIGIN,
    audience: new URL(APP_URL).origin,
    now: Math.floor(now.getTime() / 1000),
  }).ok;
}
