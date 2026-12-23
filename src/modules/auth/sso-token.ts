import { createPublicKey, verify, type KeyObject } from "node:crypto";

// Single sign-on from the Lidmaat dashboard (website docs/04-techniek.md §3). The dashboard signs a short-lived token
// with an Ed25519 key; this instance only knows the public key, so it cannot make tokens itself, and a self-hosted
// installation (no key set) has no SSO at all. This file only checks a token; src/modules/auth/sso.ts uses it.

/** A token is valid for at most this long (exp - iat), however far in the future `exp` is. */
export const SSO_MAX_LIFETIME_SECONDS = 60;
/** How far the clock of the dashboard may be ahead of ours. */
const CLOCK_SKEW_SECONDS = 30;
const TYPE = "lidmaat-sso";

export type SsoClaims = { iss: string; aud: string; sub: string; jti: string; iat: number; exp: number; role: "owner" | "admin" };
export type SsoFailure = "malformed" | "unknown_key" | "bad_signature" | "bad_claims" | "expired";

/**
 * The public keys by `kid`. The setting is a comma-separated list of `kid:key` (key = the 32 raw bytes, base64url), or one key
 * without a `kid:` (it gets kid "1"). Several keys at once make a rotation possible.
 */
export function parsePublicKeys(setting: string): Map<string, KeyObject> {
  const keys = new Map<string, KeyObject>();
  for (const entry of setting
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    const colon = entry.indexOf(":");
    const kid = colon === -1 ? "1" : entry.slice(0, colon);
    const x = colon === -1 ? entry : entry.slice(colon + 1);
    keys.set(kid, createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }));
  }
  return keys;
}

const b64 = (s: string) => Buffer.from(s, "base64url");

function json(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(b64(part).toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export type DashboardTokenOptions = { keys: Map<string, KeyObject>; issuer: string; audience: string; now?: number };

/**
 * Every token the dashboard signs (single sign-on here, usage figures in src/modules/usage/token.ts): EdDSA with a known `kid`, our
 * `typ`, issuer and audience, short-lived. `claims` checks what is particular to the type. The one gate in front of SSO and /usage.
 */
export function verifyDashboardToken(
  token: string,
  options: DashboardTokenOptions & {
    typ: string;
    maxLength: number;
    maxLifetime: number;
    claims: (payload: Record<string, unknown>) => boolean;
  },
):
  | { ok: true; payload: Record<string, unknown> & { iss: string; aud: string; iat: number; exp: number } }
  | { ok: false; reason: SsoFailure } {
  const parts = token.split(".");
  if (parts.length !== 3 || token.length > options.maxLength) return { ok: false, reason: "malformed" };
  const [h, p, s] = parts as [string, string, string];
  const header = json(h);
  const payload = json(p);
  if (!header || !payload) return { ok: false, reason: "malformed" };
  if (header.alg !== "EdDSA" || header.typ !== options.typ || typeof header.kid !== "string") return { ok: false, reason: "malformed" };
  const key = options.keys.get(header.kid);
  if (!key) return { ok: false, reason: "unknown_key" };
  if (!verify(null, Buffer.from(`${h}.${p}`), key, b64(s))) return { ok: false, reason: "bad_signature" };

  const now = options.now ?? Math.floor(Date.now() / 1000);
  const { iss, aud, iat, exp } = payload;
  if (
    iss !== options.issuer ||
    aud !== options.audience ||
    typeof iat !== "number" ||
    typeof exp !== "number" ||
    exp - iat > options.maxLifetime ||
    iat > now + CLOCK_SKEW_SECONDS ||
    !options.claims(payload)
  ) {
    return { ok: false, reason: "bad_claims" };
  }
  if (exp <= now) return { ok: false, reason: "expired" };
  return { ok: true, payload: { ...payload, iss, aud, iat, exp } };
}

export function verifySsoToken(
  token: string,
  options: DashboardTokenOptions,
): { ok: true; claims: SsoClaims } | { ok: false; reason: SsoFailure } {
  const checked = verifyDashboardToken(token, {
    ...options,
    typ: TYPE,
    maxLength: 2048,
    maxLifetime: SSO_MAX_LIFETIME_SECONDS,
    claims: ({ sub, jti, role, email_verified }) =>
      typeof sub === "string" &&
      sub.includes("@") &&
      typeof jti === "string" &&
      jti.length >= 16 &&
      jti.length <= 100 &&
      (role === "owner" || role === "admin") &&
      email_verified === true,
  });
  if (!checked.ok) return checked;
  const { iss, aud, sub, jti, iat, exp, role } = checked.payload;
  return { ok: true, claims: { iss, aud, iat, exp, sub: sub as string, jti: jti as string, role: role as SsoClaims["role"] } };
}
