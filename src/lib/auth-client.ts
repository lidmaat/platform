"use client";

import { twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

// Same origin as the page, so no baseURL: works on every domain of the instance.
export const authClient = createAuthClient({ plugins: [twoFactorClient()] });

/** The answer of a sign-in that was right but needs the second step. */
export function needsTwoFactor(data: unknown): boolean {
  return !!data && typeof data === "object" && "twoFactorRedirect" in data && !!data.twoFactorRedirect;
}

/** A code from an authenticator app, as typed: spaces are allowed. */
export const TOTP_PATTERN = "[0-9 ]{6,7}";
export const normalizeCode = (value: FormDataEntryValue | null) => String(value).replace(/\s+/g, "");
