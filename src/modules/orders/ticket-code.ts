import { createPrivateKey, createPublicKey, hkdfSync, sign, verify, type KeyObject } from "node:crypto";
import { env } from "@/env";
import { processState } from "@/server/process-state";

// What a ticket's QR code holds (design doc 02 §2.12): `v1.<code>.<signature>`, the signature being Ed25519 over
// `v1.<code>`. A scanner holding only the public key can tell a genuine ticket from a made-up code without
// asking the server; whether it was used already is the server's to say. The key pair is derived from
// BETTER_AUTH_SECRET, so nothing extra is stored. New QR codes are signed with the current secret; the ones
// in BETTER_AUTH_SECRET_PREVIOUS still verify, so a routine rotation does not invalidate printed tickets. After a
// leak the old secret is left out on purpose (README, "After a leak"): with it and the ticket codes, anyone could
// sign tickets that scan as genuine.

const VERSION = "v1";
// RFC 8410: the fixed start of a PKCS#8 Ed25519 private key; the 32-byte seed follows.
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

type Pair = { privateKey: KeyObject; publicKey: KeyObject };

// Derived once per secret and kept: deriving is cheap, but a PDF or an order page asks for many.
const cache = processState("tickets.keys", () => ({ pairs: new Map<string, Pair>() }));

function pairFor(secret: string): Pair {
  let pair = cache.pairs.get(secret);
  if (!pair) {
    const seed = Buffer.from(hkdfSync("sha256", secret, "", "lidmaat:ticket-signing", 32));
    const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
    pair = { privateKey, publicKey: createPublicKey(privateKey) };
    cache.pairs.set(secret, pair);
  }
  return pair;
}

/** The current key pair: QR codes are signed with this one. */
function pair() {
  return pairFor(env().BETTER_AUTH_SECRET);
}

/** The text for the QR code of the ticket with this code. */
export function ticketQr(code: string): string {
  const signed = `${VERSION}.${code}`;
  return `${signed}.${sign(null, Buffer.from(signed), pair().privateKey).toString("base64url")}`;
}

/** The ticket code in a scanned QR text, or null when it is not one of ours (or was changed). */
export function codeFromQr(text: string): string | null {
  const [version, code, signature, ...rest] = text.trim().split(".");
  if (version !== VERSION || !code || !signature || rest.length > 0) return null;
  const signed = Buffer.from(`${version}.${code}`);
  const sig = Buffer.from(signature, "base64url");
  // Verify against the current key and every previous secret: a printed ticket survives a rotation.
  const accepted = [env().BETTER_AUTH_SECRET, ...(env().BETTER_AUTH_SECRET_PREVIOUS ?? [])];
  return accepted.some((secret) => verify(null, signed, pairFor(secret).publicKey, sig)) ? code : null;
}

/** The public key (SPKI, base64url) an offline scanner needs to check QR codes. */
export const ticketPublicKey = (): string => pair().publicKey.export({ format: "der", type: "spki" }).toString("base64url");
