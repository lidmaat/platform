import { verifyDashboardToken, type DashboardTokenOptions, type SsoFailure } from "@/modules/auth/sso-token";

// A signed request from the Lidmaat dashboard for the usage figures of this instance (website docs/07-abonnementen.md). Same
// key and format as the single sign-on token (sso-token.ts) but its own `typ` and `scope`, so a sign-in token can never read
// the figures and the other way round. Short-lived; the figures are only counts, so a repeat inside the minute needs no jti.

const TYPE = "lidmaat-usage";
export const USAGE_MAX_LIFETIME_SECONDS = 60;

export type UsageFailure = SsoFailure;

export function verifyUsageToken(token: string, options: DashboardTokenOptions): { ok: true } | { ok: false; reason: UsageFailure } {
  const checked = verifyDashboardToken(token, {
    ...options,
    typ: TYPE,
    maxLength: 1024,
    maxLifetime: USAGE_MAX_LIFETIME_SECONDS,
    claims: ({ scope }) => scope === "usage",
  });
  return checked.ok ? { ok: true } : checked;
}
