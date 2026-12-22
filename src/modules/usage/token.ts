import { verify, type KeyObject } from "node:crypto";

// A signed request from the Lidmaat dashboard for the usage figures of this instance (website docs/07-abonnementen.md). Same
// key and format as the single sign-on token (sso-token.ts) but its own `typ` and `scope`, so a sign-in token can never read
// the figures and the other way round. Short-lived; the figures are only counts, so a repeat inside the minute needs no jti.

const TYPE = "lidmaat-usage";
export const USAGE_MAX_LIFETIME_SECONDS = 60;
const CLOCK_SKEW_SECONDS = 30;

export type UsageFailure = "malformed" | "unknown_key" | "bad_signature" | "bad_claims" | "expired";

const b64 = (s: string) => Buffer.from(s, "base64url");

function json(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(b64(part).toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function verifyUsageToken(
  token: string,
  options: { keys: Map<string, KeyObject>; issuer: string; audience: string; now?: number },
): { ok: true } | { ok: false; reason: UsageFailure } {
  const parts = token.split(".");
  if (parts.length !== 3 || token.length > 1024) return { ok: false, reason: "malformed" };
  const [h, p, s] = parts as [string, string, string];
  const header = json(h);
  const payload = json(p);
  if (!header || !payload) return { ok: false, reason: "malformed" };
  if (header.alg !== "EdDSA" || header.typ !== TYPE || typeof header.kid !== "string") return { ok: false, reason: "malformed" };
  const key = options.keys.get(header.kid);
  if (!key) return { ok: false, reason: "unknown_key" };
  if (!verify(null, Buffer.from(`${h}.${p}`), key, b64(s))) return { ok: false, reason: "bad_signature" };

  const now = options.now ?? Math.floor(Date.now() / 1000);
  const { iss, aud, scope, iat, exp } = payload;
  if (
    iss !== options.issuer ||
    aud !== options.audience ||
    scope !== "usage" ||
    typeof iat !== "number" ||
    typeof exp !== "number" ||
    exp - iat > USAGE_MAX_LIFETIME_SECONDS ||
    iat > now + CLOCK_SKEW_SECONDS
  ) {
    return { ok: false, reason: "bad_claims" };
  }
  if (exp <= now) return { ok: false, reason: "expired" };
  return { ok: true };
}
