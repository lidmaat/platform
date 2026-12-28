import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { env } from "@/env";
import { logger } from "./logger";

// Secrets that must sit in the database, such as the one-time links in queued mails and the keys of
// payment providers: sealed with AES-256-GCM under a key derived from BETTER_AUTH_SECRET, so a copy of
// the database or a backup alone does not give them away. New seals always use the current secret;
// BETTER_AUTH_SECRET_PREVIOUS keeps the old ones readable across a routine rotation (sessions still end —
// log in again after rotating). Without the previous secrets, earlier seals are unreadable and payment
// keys have to be entered again: what happens after a leak (README, "After a leak").

/**
 * The secret of a link: 43 random characters. Of a basket or order (design doc 05 §2: /t/<token>) and of an
 * invite; the database finds it by its sha256.
 */
export const newToken = (): string => randomBytes(32).toString("base64url");
export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** The key for `purpose` under every accepted secret: current first, then each previous one. */
const keys = (purpose: string): Buffer[] =>
  [env().BETTER_AUTH_SECRET, ...(env().BETTER_AUTH_SECRET_PREVIOUS ?? [])].map((secret) =>
    Buffer.from(hkdfSync("sha256", secret, "", `lidmaat:${purpose}`, 32)),
  );

const key = (purpose: string) => keys(purpose)[0]!;

/** Like newToken, but the same for the same `from`: nobody without the secret can work it out. */
export const derivedToken = (from: string): string => createHmac("sha256", key("token")).update(from).digest("base64url");

/** `value` as JSON, encrypted for `purpose` (another purpose cannot open it). */
export function seal(value: unknown, purpose: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(purpose), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((part) => part.toString("base64url")).join(".");
}

/** A sealed value that cannot be opened: almost always sealed under another BETTER_AUTH_SECRET. */
export class SealError extends Error {
  constructor(purpose: string, options?: ErrorOptions) {
    super(
      `cannot open a sealed value (${purpose}): it was sealed with another BETTER_AUTH_SECRET, or the data was changed. ` +
        "Restore the BETTER_AUTH_SECRET this database was made with (or list it in BETTER_AUTH_SECRET_PREVIOUS), or enter the affected secrets again.",
      options,
    );
    this.name = "SealError";
  }
}

/** The value `seal` was given; throws a `SealError` when it was changed, sealed for something else, or sealed under an unknown secret. */
export function unseal(sealed: string, purpose: string): unknown {
  const [iv, tag, body] = sealed.split(".").map((part) => Buffer.from(part, "base64url"));
  if (!iv || !tag || !body) throw new SealError(purpose);
  // Trying each accepted secret is cheap (a handful at most) and keeps the format unchanged: no key id in the seal.
  let lastErr: unknown;
  for (const k of keys(purpose)) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", k, iv, { authTagLength: 16 });
      decipher.setAuthTag(tag);
      return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8"));
    } catch (err) {
      lastErr = err;
    }
  }
  throw new SealError(purpose, { cause: lastErr });
}

/**
 * `unseal`, for where the value is a convenience (a link in a mail, a page address): null when it cannot be
 * opened, logged, so the work around it (confirming a paid order) goes on.
 */
export function unsealOrNull(sealed: string, purpose: string): unknown {
  try {
    return unseal(sealed, purpose);
  } catch (err) {
    logger.error({ err }, "a sealed value could not be opened; going on without it");
    return null;
  }
}
