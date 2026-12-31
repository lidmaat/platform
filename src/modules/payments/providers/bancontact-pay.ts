import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { isPublicWebsiteUrl } from "@/core/organization";
import { type PaymentMode, type ProviderPaymentState } from "@/core/payments";
import { processState } from "@/server/process-state";
import type { CallbackEvent, PaymentProviderModule, ProviderStatus } from "../types";

// Bancontact Pay (design doc 02 §2.10.1), the "Bancontact Pro Merchant Payment API" v3 (docs.bancontactpro.com,
// formerly Payconiq). We create a payment, the buyer pays in the app (QR on a desktop, the app link on
// a phone), and Bancontact calls back with a JWS-signed message. Refunds are manual in v1 (no refund API).
//
// How long a payment lives depends on the product behind the API key: 20 minutes for Online Sales, 2 for On a Display.
//
// Still to check against the preprod environment: whether PENDING_MERCHANT_ACKNOWLEDGEMENT can occur on our
// profile (it needs POST /v3/payments/{id}/acknowledge, not built).

const BASE: Record<PaymentMode, string> = {
  test: "https://merchant.api.preprod.bancontact.net",
  live: "https://merchant.api.bancontact.net",
};
const JWKS: Record<PaymentMode, string> = {
  test: "https://jwks.preprod.bancontact.net/",
  live: "https://jwks.bancontact.net/",
};
/** One key of the JWKS, as the document gives it. */
type Jwk = Record<string, unknown>;
const TIMEOUT_MS = 10_000;
/** "Merchants should cache JWKs for up to 12 hours and re-fetch if verification fails." */
const JWKS_TTL_MS = 12 * 60 * 60_000;
/** A new JWKS is not fetched more than once in this time, whatever the callbacks claim (a flood of bad `kid`s). */
const JWKS_MIN_REFETCH_MS = 60_000;

const CreatedSchema = z.object({
  paymentId: z.string().min(1),
  expiresAt: z.string(),
  _links: z.object({
    checkout: z.object({ href: z.string() }).optional(),
    deeplink: z.object({ href: z.string() }).optional(),
    qrcode: z.object({ href: z.string() }).optional(),
  }),
});
const StatusSchema = z.object({ status: z.string(), amount: z.number().int(), currency: z.string() });
const CallbackBodySchema = z.object({ paymentId: z.string().min(1) });
const JwksSchema = z.object({ keys: z.array(z.record(z.string(), z.unknown())) });

/** What Bancontact says about a payment, as one of ours. Unknown words are "still pending": never invent money. */
export function mapStatus(status: string): ProviderPaymentState {
  switch (status) {
    case "SUCCEEDED":
      return "paid";
    case "FAILED":
    case "AUTHORIZATION_FAILED":
      return "failed";
    case "CANCELLED":
    case "VOIDED":
      return "cancelled";
    case "EXPIRED":
      return "expired";
    default:
      return "pending";
  }
}

/** SEPA-friendly text of at most `max` characters: what the bank accepts in a description or reference. */
const sepa = (text: string, max: number) => text.replace(/[^A-Za-z0-9 /\-?:().,'+]/g, "").slice(0, max);

async function call(mode: PaymentMode, apiKey: string, path: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(`${BASE[mode]}${path}`, {
    ...init,
    headers: {
      ...init.headers,
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) {
    // A web page instead of JSON means the request was turned away before it reached the API: in our experience
    // because of a callbackUrl or returnUrl on localhost.
    const edge = res.status === 403 && (res.headers.get("content-type") ?? "").includes("text/html");
    const hint = edge ? " (refused before the API: are callbackUrl and returnUrl public https addresses, not localhost?)" : "";
    throw new Error(`Bancontact ${init.method ?? "GET"} ${path}: ${res.status} ${text.slice(0, 300)}${hint}`);
  }
  return JSON.parse(text);
}

// The public keys the callbacks are signed with, kept for a while per environment.
const keys = processState("payments.bancontact.jwks", () => new Map<PaymentMode, { at: number; keys: Jwk[]; fetchedAt: number }>());

async function jwkFor(mode: PaymentMode, kid: string): Promise<Jwk | null> {
  const find = (list: Jwk[]) => list.find((k) => k.kid === kid) ?? null;
  const cached = keys.get(mode);
  const now = Date.now();
  if (cached && now - cached.at < JWKS_TTL_MS) {
    const hit = find(cached.keys);
    if (hit) return hit;
    // Not in the list: a new key may have been published, but not more than once a minute.
    if (now - cached.fetchedAt < JWKS_MIN_REFETCH_MS) return null;
  }
  const res = await fetch(JWKS[mode], { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`JWKS ${res.status}`);
  const fresh = JwksSchema.parse(await res.json()).keys;
  keys.set(mode, { at: now, keys: fresh, fetchedAt: now });
  return find(fresh);
}

const b64 = (part: string) => Buffer.from(part, "base64url");

/**
 * Checks the detached JWS of a callback (ES256 over `header.body`) and returns what it says. The
 * signature header is `base64url(header)..base64url(signature)`: the body travels beside it.
 */
async function verifyCallback(mode: PaymentMode, request: Request): Promise<CallbackEvent> {
  const signature = request.headers.get("signature");
  const parts = signature?.split(".");
  if (!parts || parts.length !== 3 || parts[1] !== "" || !parts[0] || !parts[2]) throw new Error("no detached signature");
  const raw = Buffer.from(await request.arrayBuffer());
  const header = JSON.parse(b64(parts[0]).toString("utf8")) as Record<string, unknown>;
  if (header.alg !== "ES256" || typeof header.kid !== "string") throw new Error("not ES256 or no kid");
  // Everything the header lists as critical has to be there: the claims about who sent it, when, and where.
  const crit = header.crit;
  if (!Array.isArray(crit) || crit.some((name) => typeof name !== "string" || !(name in header)))
    throw new Error("critical claims missing");
  const jti = header["https://payconiq.com/jti"];
  if (typeof jti !== "string" || !jti) throw new Error("no jti");

  const jwk = await jwkFor(mode, header.kid);
  if (!jwk) throw new Error("unknown kid");
  const thumbprint = jwk["x5t#S256"];
  if (thumbprint !== undefined && header["x5t#S256"] !== undefined && thumbprint !== header["x5t#S256"])
    throw new Error("certificate thumbprint differs");
  const ok = verify(
    "sha256",
    Buffer.from(`${parts[0]}.${raw.toString("base64url")}`),
    { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
    b64(parts[2]),
  );
  if (!ok) throw new Error("signature does not match");

  const body = CallbackBodySchema.parse(JSON.parse(raw.toString("utf8")));
  return { externalEventId: jti, providerPaymentId: body.paymentId, payload: JSON.parse(raw.toString("utf8")) };
}

export const bancontactPay: PaymentProviderModule = {
  id: "bancontact_pay",
  settings: [{ key: "apiKey", secret: true }],
  // The key's form does not say which environment it is for, so only a missing key is a problem here.
  checkConfig: (_mode, config) => (config.apiKey?.trim() ? null : { setting: "apiKey", reason: "missing" as const }),

  async createPayment({ mode, config }, input) {
    const created = CreatedSchema.parse(
      await call(mode, config.apiKey!, "/v3/payments", {
        method: "POST",
        body: JSON.stringify({
          amount: input.amountCents,
          currency: "EUR",
          description: sepa(input.description, 35),
          reference: sepa(input.description, 35),
          // Bancontact refuses the whole payment over any other address (while developing); without it the buyer goes back by hand.
          ...(isPublicWebsiteUrl(input.returnUrl) ? { returnUrl: input.returnUrl } : {}),
          ...(input.callbackUrl ? { callbackUrl: input.callbackUrl } : {}),
        }),
      }),
    );
    const links = created._links;
    return {
      providerPaymentId: created.paymentId,
      checkoutUrl: links.checkout?.href ?? links.deeplink?.href,
      qrPayload: links.deeplink?.href,
      expiresAt: new Date(created.expiresAt),
      data: { qrcode: links.qrcode?.href ?? null },
    };
  },

  async getStatus({ mode, config }, { providerPaymentId }): Promise<ProviderStatus> {
    const payment = StatusSchema.parse(await call(mode, config.apiKey!, `/v3/payments/${encodeURIComponent(providerPaymentId)}`));
    return { state: mapStatus(payment.status), amountCents: payment.amount, currency: payment.currency };
  },

  handleCallback: ({ mode }, request) => verifyCallback(mode, request),
};

/** For tests: forget the public keys that were fetched. */
export const forgetBancontactKeys = () => keys.clear();
