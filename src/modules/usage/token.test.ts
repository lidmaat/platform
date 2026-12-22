import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parsePublicKeys } from "@/modules/auth/sso-token";
import { verifyUsageToken } from "./token";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const keys = parsePublicKeys(`1:${(publicKey.export({ format: "jwk" }) as { x: string }).x}`);
const NOW = 1_800_000_000;
const base = { iss: "https://lidmaat.be", aud: "https://a.lidmaat.app", scope: "usage", iat: NOW, exp: NOW + 60 };

function token(payload: Record<string, unknown> = {}, typ = "lidmaat-usage") {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = enc({ alg: "EdDSA", typ, kid: "1" });
  const body = enc({ ...base, ...payload });
  return `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), privateKey).toString("base64url")}`;
}
const check = (t: string, now = NOW) => verifyUsageToken(t, { keys, issuer: "https://lidmaat.be", audience: "https://a.lidmaat.app", now });

describe("verifyUsageToken", () => {
  it("accepts a good token", () => expect(check(token())).toEqual({ ok: true }));
  it("refuses a sign-in token (another type)", () => expect(check(token({}, "lidmaat-sso"))).toEqual({ ok: false, reason: "malformed" }));
  it("refuses another scope, issuer or instance", () => {
    expect(check(token({ scope: "login" }))).toEqual({ ok: false, reason: "bad_claims" });
    expect(check(token({ iss: "https://evil.example" }))).toEqual({ ok: false, reason: "bad_claims" });
    expect(check(token({ aud: "https://b.lidmaat.app" }))).toEqual({ ok: false, reason: "bad_claims" });
  });
  it("refuses an expired token and a long lifetime", () => {
    expect(check(token(), NOW + 61)).toEqual({ ok: false, reason: "expired" });
    expect(check(token({ exp: NOW + 61 }))).toEqual({ ok: false, reason: "bad_claims" });
  });
  it("refuses a signature by another key", () => {
    const other = generateKeyPairSync("ed25519").privateKey;
    const [h, p] = token().split(".");
    expect(check(`${h}.${p}.${sign(null, Buffer.from(`${h}.${p}`), other).toString("base64url")}`)).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });
});
