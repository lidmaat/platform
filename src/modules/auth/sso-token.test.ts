import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parsePublicKeys, verifySsoToken } from "./sso-token";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const x = (publicKey.export({ format: "jwk" }) as { x: string }).x;
const keys = parsePublicKeys(`1:${x}`);
const NOW = 1_800_000_000;
const base = {
  iss: "https://lidmaat.be",
  aud: "https://a.lidmaat.app",
  sub: "an@example.org",
  jti: "0123456789abcdef0123",
  iat: NOW,
  exp: NOW + 60,
  role: "owner",
  email_verified: true,
};

function token(payload: Record<string, unknown> = {}, opts: { kid?: string; key?: KeyObject; alg?: string } = {}) {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = enc({ alg: opts.alg ?? "EdDSA", typ: "lidmaat-sso", kid: opts.kid ?? "1" });
  const body = enc({ ...base, ...payload });
  return `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), opts.key ?? privateKey).toString("base64url")}`;
}
const check = (t: string, now = NOW) => verifySsoToken(t, { keys, issuer: "https://lidmaat.be", audience: "https://a.lidmaat.app", now });

describe("verifySsoToken", () => {
  it("accepts a good token", () => expect(check(token())).toMatchObject({ ok: true, claims: { sub: "an@example.org", role: "owner" } }));
  it("refuses a token for another instance", () =>
    expect(check(token({ aud: "https://b.lidmaat.app" }))).toEqual({ ok: false, reason: "bad_claims" }));
  it("refuses another issuer", () => expect(check(token({ iss: "https://evil.example" }))).toEqual({ ok: false, reason: "bad_claims" }));
  it("refuses an expired token", () => expect(check(token(), NOW + 61)).toEqual({ ok: false, reason: "expired" }));
  it("refuses a lifetime over 60 seconds", () => expect(check(token({ exp: NOW + 61 }))).toEqual({ ok: false, reason: "bad_claims" }));
  it("refuses an unverified address", () => expect(check(token({ email_verified: false }))).toEqual({ ok: false, reason: "bad_claims" }));
  it("refuses a role that is not owner or admin", () =>
    expect(check(token({ role: "root" }))).toEqual({ ok: false, reason: "bad_claims" }));
  it("refuses a token from the future", () =>
    expect(check(token({ iat: NOW + 120, exp: NOW + 150 }))).toEqual({ ok: false, reason: "bad_claims" }));
  it("refuses a signature by another key", () => {
    const other = generateKeyPairSync("ed25519").privateKey;
    expect(check(token({}, { key: other }))).toEqual({ ok: false, reason: "bad_signature" });
  });
  it("refuses an unknown kid and another algorithm", () => {
    expect(check(token({}, { kid: "9" }))).toEqual({ ok: false, reason: "unknown_key" });
    expect(check(token({}, { alg: "none" }))).toEqual({ ok: false, reason: "malformed" });
  });
  it("refuses a changed payload", () => {
    const [h, , s] = token().split(".");
    const p = Buffer.from(JSON.stringify({ ...base, sub: "other@example.org" })).toString("base64url");
    expect(check(`${h}.${p}.${s}`)).toEqual({ ok: false, reason: "bad_signature" });
  });
  it("refuses rubbish", () => expect(check("abc")).toEqual({ ok: false, reason: "malformed" }));
});
