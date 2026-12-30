import { generateKeyPairSync, sign } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { auditLog, order, paymentProviderAccount, payment, ticket, webhookEvent } from "@/db/schema";
import { checkout, holdSeats } from "@/modules/orders";
import { sealPurpose, webhookUrl } from "@/modules/payments";
import { forgetBancontactKeys } from "@/modules/payments/providers/bancontact-pay";
import { unseal } from "@/server/seal";
import { stopRealtime } from "@/modules/realtime/hub";
import { stopQueue } from "@/server/queue";
import { resetDatabase, seedOrg, signInAs, withEnv } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";

// Connecting a payment provider (settings, secrets that stay secret) and paying through it, with a
// pretend Bancontact: from the API key typed in /dashboard/settings to a confirmed order.

const api = createApi();
const ORIGIN = "http://localhost:3000";
let admin: string;
let board: string;
const fetchMock = vi.fn<typeof fetch>();
const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

// Stripe's side is a pretend Stripe: the SDK module is replaced, so no test can reach the real API.
// The real `webhooks` stays, so callbacks are verified for real.
const stripeMocks = vi.hoisted(() => ({ create: vi.fn(), retrieve: vi.fn() }));
vi.mock("stripe", async (importOriginal) => {
  const mod = await importOriginal<typeof import("stripe")>();
  const RealStripe = mod.default;
  class FakeStripe {
    static webhooks = RealStripe.webhooks;
    readonly webhooks = RealStripe.webhooks;
    readonly checkout = { sessions: { create: stripeMocks.create, retrieve: stripeMocks.retrieve } };
  }
  return { ...mod, default: FakeStripe };
});

const send = (
  method: string,
  path: string,
  options: { cookie?: string; body?: object; headers?: Record<string, string>; raw?: string } = {},
) =>
  api.request(`${ORIGIN}/api/v1${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...((options.body ?? options.raw) ? { "content-type": "application/json" } : {}),
      ...options.headers,
    },
    body: options.raw ?? (options.body ? JSON.stringify(options.body) : undefined),
  });
const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;
const connect = (body: object) => send("PUT", "/payment-providers/bancontact_pay", { cookie: admin, body });

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  board = await signInAs("board");
  forgetBancontactKeys();
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

describe("/payment-providers", () => {
  it("lists the providers, without ever showing a secret, and says what is wrong when incomplete", async () => {
    const res = await send("GET", "/payment-providers", { cookie: admin });
    expect(res.status).toBe(200);
    expect((await json<{ providers: unknown[] }>(res)).providers).toEqual([
      {
        id: "stripe",
        mode: "test",
        enabled: false,
        complete: false,
        problem: { setting: "apiKey", reason: "missing" },
        callbackUrl: null,
        settings: [
          { key: "apiKey", secret: true, set: false, value: null },
          { key: "webhookSecret", secret: true, set: false, value: null },
        ],
      },
      {
        id: "bancontact_pay",
        mode: "test",
        enabled: false,
        complete: false,
        problem: { setting: "apiKey", reason: "missing" },
        callbackUrl: null,
        settings: [{ key: "apiKey", secret: true, set: false, value: null }],
      },
    ]);

    await connect({ mode: "test", enabled: false, settings: { apiKey: "super-secret-key" } });
    const after = await json<{ providers: { id: string; settings: unknown[]; complete: boolean; problem: unknown }[] }>(
      await send("GET", "/payment-providers", { cookie: admin }),
    );
    expect(after.providers.find((p) => p.id === "bancontact_pay")).toMatchObject({
      complete: true,
      problem: null,
      settings: [{ key: "apiKey", secret: true, set: true, value: null }],
    });
    expect(JSON.stringify(after)).not.toContain("super-secret-key");
  });

  it("checks Stripe's keys against the chosen environment and never shows a secret", async () => {
    const put = (body: object) => send("PUT", "/payment-providers/stripe", { cookie: admin, body });
    // A test key saved for live mode is kept (not switched on), but listed as the wrong environment:
    expect((await put({ mode: "live", enabled: false, settings: { apiKey: "rk_test_123", webhookSecret: "whsec_123" } })).status).toBe(200);
    const res = await json<{ providers: { id: string; complete: boolean; problem: unknown }[] }>(
      await send("GET", "/payment-providers", { cookie: admin }),
    );
    expect(res.providers.find((p) => p.id === "stripe")).toMatchObject({
      complete: false,
      problem: { setting: "apiKey", reason: "wrong_mode" },
    });
    // Switching on with it is refused:
    const wrongMode = await json(
      await put({ mode: "live", enabled: true, settings: { apiKey: "rk_test_123", webhookSecret: "whsec_123" } }),
    );
    expect(wrongMode).toMatchObject({ code: "payment_provider_incomplete" });
    // A secret key (sk_…) is never accepted, in either environment: restricted keys only.
    expect(
      (await put({ mode: "test", enabled: false, settings: { apiKey: "sk_test_51UgSxFCb9eY2U6e", webhookSecret: "whsec_123" } })).status,
    ).toBe(200);
    const skRes = await json<{ providers: { id: string; problem: unknown }[] }>(await send("GET", "/payment-providers", { cookie: admin }));
    expect(skRes.providers.find((p) => p.id === "stripe")).toMatchObject({ problem: { setting: "apiKey", reason: "invalid" } });
    // A well-formed pair for test mode is complete, and the secrets stay sealed:
    expect(
      (await put({ mode: "test", enabled: true, settings: { apiKey: "rk_test_4eC39HqLyjWDarjtT1zdp7dc", webhookSecret: "whsec_abc123" } }))
        .status,
    ).toBe(200);
    const after = await json<{ providers: { id: string; complete: boolean; settings: { set: boolean; value: unknown }[] }[] }>(
      await send("GET", "/payment-providers", { cookie: admin }),
    );
    const stripe = after.providers.find((p) => p.id === "stripe")!;
    expect(stripe.complete).toBe(true);
    expect(stripe.settings).toEqual([
      { key: "apiKey", secret: true, set: true, value: null },
      { key: "webhookSecret", secret: true, set: true, value: null },
    ]);
    expect(JSON.stringify(after)).not.toContain("rk_test_4eC39HqLyjWDarjtT1zdp7dc");
    expect(JSON.stringify(after)).not.toContain("whsec_abc123");
    const [row] = await db().select().from(paymentProviderAccount).where(eq(paymentProviderAccount.provider, "stripe"));
    expect(JSON.stringify(row)).not.toContain("rk_test_4eC39HqLyjWDarjtT1zdp7dc");
    expect(JSON.stringify(row)).not.toContain("whsec_abc123");
  });

  it("seals the key in the database, keeps it when left empty and clears it on null", async () => {
    await connect({ mode: "test", enabled: false, settings: { apiKey: "super-secret-key" } });
    const [row] = await db().select().from(paymentProviderAccount);
    expect(row!.credentialsSealed).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(JSON.stringify(row)).not.toContain("super-secret-key");

    // Empty: kept. Another mode, switched on: still works with the key that was set.
    expect((await connect({ mode: "live", enabled: true, settings: { apiKey: "" } })).status).toBe(200);
    const [kept] = await db().select().from(paymentProviderAccount);
    expect(kept).toMatchObject({ mode: "live", enabled: true });
    // Sealed afresh each time (a new random number), but it still holds the same key.
    expect(unseal(kept!.credentialsSealed!, sealPurpose("bancontact_pay"))).toEqual({ apiKey: "super-secret-key" });
    expect(unseal(row!.credentialsSealed!, sealPurpose("bancontact_pay"))).toEqual({ apiKey: "super-secret-key" });
    // Sealed for this provider only: another purpose cannot open it.
    expect(() => unseal(kept!.credentialsSealed!, sealPurpose("mollie"))).toThrow();
    // null empties it, and then it cannot stay switched on.
    const cleared = await connect({ mode: "live", enabled: true, settings: { apiKey: null } });
    expect(cleared.status).toBe(409);
    expect(await json(cleared)).toMatchObject({ code: "payment_provider_incomplete", errors: [{ path: "settings.apiKey" }] });
  });

  it("refuses switching on without a key, unknown settings and unknown providers", async () => {
    const incomplete = await connect({ mode: "test", enabled: true, settings: {} });
    expect(incomplete.status).toBe(409);
    expect(await json(incomplete)).toMatchObject({ code: "payment_provider_incomplete" });
    expect((await connect({ mode: "test", enabled: false, settings: { nope: "x" } })).status).toBe(400);
    expect(
      (await send("PUT", "/payment-providers/mollie", { cookie: admin, body: { mode: "test", enabled: false, settings: {} } })).status,
    ).toBe(404);
  });

  it("is for whoever manages the settings, and the change is in the audit trail without the key", async () => {
    expect((await send("GET", "/payment-providers", { cookie: board })).status).toBe(403);
    expect((await send("GET", "/payment-providers")).status).toBe(401);
    await connect({ mode: "test", enabled: true, settings: { apiKey: "super-secret-key" } });
    const [entry] = await db().select().from(auditLog).where(eq(auditLog.action, "payment_provider.update"));
    expect(entry).toMatchObject({ entityType: "payment_provider", entityLabel: "bancontact_pay" });
    expect(JSON.stringify(entry!.changes)).not.toContain("super-secret-key");
    expect(entry!.changes).toMatchObject({ enabled: { to: true }, apiKey: { to: "[redacted]" }, changedSecrets: { to: ["apiKey"] } });

    // A new key for the same mode is allowed, and visible as a change without its value:
    await connect({ mode: "test", enabled: true, settings: { apiKey: "another-secret-key" } });
    const entries = await db().select().from(auditLog).where(eq(auditLog.action, "payment_provider.update"));
    const last = entries.at(-1)!;
    expect(JSON.stringify(last.changes)).not.toContain("another-secret-key");
    expect(last.changes).toMatchObject({ changedSecrets: { to: ["apiKey"] } });
    expect(last.changes).not.toHaveProperty("apiKey"); // two equal REDACTED values would hide it
  });

  it("refuses switching between test and live while the provider has a payment in progress or needing attention", async () => {
    await connect({ mode: "test", enabled: true, settings: { apiKey: "super-secret-key" } });
    // An order waiting for payment, and a payment of this provider that is still pending:
    const { performanceId } = await publishedRowEvent(admin);
    const keys = await seatKeysOf(performanceId);
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [keys[0]!, keys[1]!] });
    await checkout({
      token: cart.token!,
      buyer: { firstName: "Jan", lastName: "Peeters", email: "jan@example.com", phone: null },
      locale: "nl",
      choices: [],
    });
    await db()
      .insert(payment)
      .values({
        orderId: (await db().select().from(order))[0]!.id,
        provider: "bancontact_pay",
        amountCents: 2500,
        status: "pending",
        providerPaymentId: "bc-busy",
        expiresAt: new Date(Date.now() + 15 * 60_000),
      });
    const refused = await connect({ mode: "live", enabled: true, settings: { apiKey: "" } });
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ code: "payment_provider_in_use" });
    // A new key for the same mode is fine:
    expect((await connect({ mode: "test", enabled: true, settings: { apiKey: "new-key" } })).status).toBe(200);

    // A payment that needs attention also blocks the switch:
    await db()
      .update(payment)
      .set({ status: "failed", providerData: { needsAttention: true } })
      .where(eq(payment.providerPaymentId, "bc-busy"));
    expect((await connect({ mode: "live", enabled: true, settings: {} })).status).toBe(409);
    // Once nothing is in progress, the switch is allowed:
    await db().update(payment).set({ status: "failed", providerData: {} }).where(eq(payment.providerPaymentId, "bc-busy"));
    expect((await connect({ mode: "live", enabled: true, settings: { apiKey: "" } })).status).toBe(200);
  });
});

describe("the address a provider calls back", () => {
  // Read from the environment, so called directly: a session cookie is named after it too (https: `__Secure-`).
  const base = { SMTP_URL: "smtp://localhost:2525", MAIL_FROM: "test@lidmaat.test" };
  const address = (url: string) => withEnv({ ...base, APP_URL: url }, () => webhookUrl("bancontact_pay"));

  it("is only given where a provider can reach it: a public https address", async () => {
    // Developing: localhost, plain http, an IP address: nothing to give (Bancontact turns such a request away).
    for (const url of ["http://localhost:3000", "https://localhost:3000", "http://tickets.example.com", "https://192.168.0.155:3000"]) {
      expect(await address(url), url).toBeNull();
    }
    expect(await address("https://tickets.example.com")).toBe("https://tickets.example.com/api/v1/webhooks/bancontact_pay");
  });
});

describe("paying through Bancontact Pay", () => {
  // Bancontact's side: a payment to create and ask about, and the key its callbacks are signed with.
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "key-1", use: "sig", alg: "ES256" };
  const b64 = (value: string | Buffer) => Buffer.from(value).toString("base64url");
  let status = "PENDING";
  let performanceSlug: string;
  let eventSlug: string;

  beforeEach(async () => {
    status = "PENDING";
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.startsWith("https://jwks.")) return reply({ keys: [jwk] });
      if (url.endsWith("/v3/payments") && init?.method === "POST") {
        return reply(
          {
            paymentId: "bc-1",
            status: "PENDING",
            expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
            _links: { deeplink: { href: "https://app/pay/bc-1" } },
          },
          201,
        );
      }
      if (url.endsWith("/v3/payments/bc-1")) return reply({ paymentId: "bc-1", status, amount: 2500, currency: "EUR" });
      return reply({ code: "NOT_FOUND" }, 404);
    });
    const shop = await publishedRowEvent(admin);
    eventSlug = shop.eventSlug;
    performanceSlug = (await db().query.performance.findFirst({ where: (t) => eq(t.id, shop.performanceId) }))!.slug;
    await connect({ mode: "test", enabled: true, settings: { apiKey: "super-secret-key" } });
  });

  const callback = (jti: string, paymentId = "bc-1") => {
    const body = JSON.stringify({ paymentId, status, amount: 2500, currency: "EUR" });
    const header = b64(
      JSON.stringify({
        alg: "ES256",
        kid: "key-1",
        "https://payconiq.com/jti": jti,
        "https://payconiq.com/iss": "Bancontact",
        crit: ["https://payconiq.com/jti", "https://payconiq.com/iss"],
      }),
    );
    const signature = sign("sha256", Buffer.from(`${header}.${b64(body)}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
    return send("POST", "/webhooks/bancontact_pay", { raw: body, headers: { signature: `${header}..${b64(signature)}` } });
  };

  async function placedOrder(): Promise<string> {
    const held = await send("POST", "/cart/seats", { body: { eventSlug, performanceSlug, seatKeys: ["a1", "a2"] } });
    const cookie = /lidmaat\.cart=[^;]+/.exec(held.headers.get("set-cookie") ?? "")![0];
    const res = await send("POST", "/checkout", {
      cookie,
      body: { buyer: { firstName: "Jan", lastName: "Peeters", email: "jan@example.com" }, locale: "nl", termsAccepted: true, choices: [] },
    });
    return (await json<{ token: string }>(res)).token;
  }

  it("creates the payment at Bancontact with the sealed key and confirms the order when a genuine callback says paid", async () => {
    const token = await placedOrder();
    const started = await send("POST", `/orders/${token}/payments`);
    expect(started.status).toBe(200);
    expect(await json(started)).toMatchObject({
      status: "pending",
      checkoutUrl: "https://app/pay/bc-1",
      qrPayload: "https://app/pay/bc-1",
    });
    const created = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/v3/payments"))!;
    expect(String(created[0])).toMatch(/^https:\/\/merchant\.api\.preprod\.bancontact\.net\//);
    expect((created[1]!.headers as Record<string, string>).Authorization).toBe("Bearer super-secret-key");
    expect(JSON.parse(created[1]!.body as string)).toMatchObject({ amount: 2500, currency: "EUR" });
    expect((await db().select().from(payment))[0]).toMatchObject({
      provider: "bancontact_pay",
      providerPaymentId: "bc-1",
      status: "pending",
    });

    // A callback that says it is paid while Bancontact itself says it is not, changes nothing: we ask.
    expect((await callback("jti-1")).status).toBe(200);
    expect((await db().select().from(order))[0]).toMatchObject({ status: "pending_payment" });

    status = "SUCCEEDED";
    expect((await callback("jti-2")).status).toBe(200);
    expect((await db().select().from(order))[0]).toMatchObject({ status: "confirmed" });
    expect(await db().select().from(ticket)).toHaveLength(2);
    // The same callback again (they retry) is recognised.
    expect(await json(await callback("jti-2"))).toEqual({ result: "duplicate" });
    expect(await db().select().from(ticket)).toHaveLength(2);
  });

  it("refuses a callback that is not signed by Bancontact", async () => {
    const token = await placedOrder();
    await send("POST", `/orders/${token}/payments`);
    status = "SUCCEEDED";
    const forged = await send("POST", "/webhooks/bancontact_pay", {
      raw: JSON.stringify({ paymentId: "bc-1", status: "SUCCEEDED" }),
      headers: { signature: "e30..AAAA" },
    });
    expect(forged.status).toBe(400);
    expect(await json(forged)).toMatchObject({ code: "webhook_invalid" });
    expect((await db().select().from(order))[0]).toMatchObject({ status: "pending_payment" });
  });

  it("says online payment is not set up when it is switched off (outside tests the test stand-in only exists in development)", async () => {
    await connect({ mode: "test", enabled: false, settings: {} });
    const token = await placedOrder();
    // The test stand-in takes over while developing: no Bancontact call is made.
    const started = await json<{ checkoutUrl: string }>(await send("POST", `/orders/${token}/payments`));
    expect(started.checkoutUrl).toMatch(/^\/pay\/test\//);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("bancontact"))).toBe(false);
  });
});

describe("paying through Stripe", () => {
  const API_KEY = "rk_test_4eC39HqLyjWDarjtT1zdp7dc";
  const SECRET = "whsec_testsecret";
  let eventSlug: string;
  let performanceSlug: string;
  let paymentStatus: string;

  beforeEach(async () => {
    paymentStatus = "unpaid";
    stripeMocks.create.mockReset();
    stripeMocks.retrieve.mockReset();
    stripeMocks.create.mockImplementation(async () => ({
      id: "cs_test_1",
      url: "https://checkout.stripe.com/c/pay/cs_test_1",
      expires_at: Math.floor((Date.now() + 31 * 60_000) / 1000),
      status: "open",
      payment_status: "unpaid",
    }));
    stripeMocks.retrieve.mockImplementation(async () => ({
      id: "cs_test_1",
      status: paymentStatus === "paid" ? "complete" : "open",
      payment_status: paymentStatus,
    }));
    const shop = await publishedRowEvent(admin);
    eventSlug = shop.eventSlug;
    performanceSlug = (await db().query.performance.findFirst({ where: (t) => eq(t.id, shop.performanceId) }))!.slug;
    const res = await send("PUT", "/payment-providers/stripe", {
      cookie: admin,
      body: { mode: "test", enabled: true, settings: { apiKey: API_KEY, webhookSecret: SECRET } },
    });
    expect(res.status).toBe(200);
  });

  async function placedOrder(): Promise<string> {
    const held = await send("POST", "/cart/seats", { body: { eventSlug, performanceSlug, seatKeys: ["a1", "a2"] } });
    const cookie = /lidmaat\.cart=[^;]+/.exec(held.headers.get("set-cookie") ?? "")![0];
    const res = await send("POST", "/checkout", {
      cookie,
      body: { buyer: { firstName: "Jan", lastName: "Peeters", email: "jan@example.com" }, locale: "nl", termsAccepted: true, choices: [] },
    });
    return (await json<{ token: string }>(res)).token;
  }

  const stripeCallback = (type: string, eventId: string, sessionId = "cs_test_1") => {
    const payload = JSON.stringify({
      id: eventId,
      type,
      created: 1_800_000_000,
      livemode: false,
      data: { object: { id: sessionId, object: "checkout.session" } },
    });
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET });
    return send("POST", "/webhooks/stripe", { raw: payload, headers: { "stripe-signature": header } });
  };

  it("starts a hosted Checkout session and confirms the order when a genuine event arrives and Stripe says paid", async () => {
    const token = await placedOrder();
    const started = await send("POST", `/orders/${token}/payments`);
    expect(started.status).toBe(200);
    expect(await json(started)).toMatchObject({
      status: "pending",
      checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_1",
      qrPayload: null,
    });
    expect(stripeMocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "payment",
        ui_mode: "hosted_page",
        allowed_payment_method_types: ["card", "bancontact"],
        managed_payments: { enabled: false },
        line_items: [{ quantity: 1, price_data: { currency: "eur", unit_amount: 2500, product_data: { name: expect.any(String) } } }],
      }),
      { idempotencyKey: expect.any(String) },
    );
    expect((await db().select().from(payment))[0]).toMatchObject({
      provider: "stripe",
      providerPaymentId: "cs_test_1",
      status: "pending",
    });

    // An event that says "completed" while Stripe itself says unpaid changes nothing: we ask Stripe.
    expect((await stripeCallback("checkout.session.completed", "evt-1")).status).toBe(200);
    expect((await db().select().from(order))[0]).toMatchObject({ status: "pending_payment" });

    paymentStatus = "paid";
    expect((await stripeCallback("checkout.session.completed", "evt-2")).status).toBe(200);
    expect((await db().select().from(order))[0]).toMatchObject({ status: "confirmed" });
    expect(await db().select().from(ticket)).toHaveLength(2);
    // The same event again (Stripe retries) is recognised and changes nothing.
    expect(await json(await stripeCallback("checkout.session.completed", "evt-2"))).toEqual({ result: "duplicate" });
    expect(await db().select().from(ticket)).toHaveLength(2);
    // Only the allowed fields were kept of the event.
    const [kept] = await db().select().from(webhookEvent).where(eq(webhookEvent.externalId, "evt-2"));
    expect(kept!.payload).toEqual({
      eventId: "evt-2",
      type: "checkout.session.completed",
      created: 1_800_000_000,
      livemode: false,
      sessionId: "cs_test_1",
    });
  });

  it("confirms a missed webhook when the buyer comes back (refresh)", async () => {
    const token = await placedOrder();
    await send("POST", `/orders/${token}/payments`);
    paymentStatus = "paid";
    const refreshed = await send("POST", `/orders/${token}/payments/refresh`);
    expect(refreshed.status).toBe(200);
    expect(await json(refreshed)).toMatchObject({ status: "paid" });
    expect((await db().select().from(order))[0]).toMatchObject({ status: "confirmed" });
    expect(await db().select().from(ticket)).toHaveLength(2);
  });

  it("answers 200 and keeps nothing for a genuine event about a payment it does not know", async () => {
    const res = await stripeCallback("checkout.session.completed", "evt-foreign", "cs_foreign");
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ result: "ignored" });
    expect(await db().select().from(webhookEvent)).toHaveLength(0);
  });

  it("refuses a callback with a wrong signature, and one from the other environment", async () => {
    const token = await placedOrder();
    await send("POST", `/orders/${token}/payments`);
    const payload = JSON.stringify({
      id: "evt-bad",
      type: "checkout.session.completed",
      created: 1_800_000_000,
      livemode: false,
      data: { object: { id: "cs_test_1" } },
    });
    const wrongSecret = Stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_other" });
    const forged = await send("POST", "/webhooks/stripe", { raw: payload, headers: { "stripe-signature": wrongSecret } });
    expect(forged.status).toBe(400);
    expect(await json(forged)).toMatchObject({ code: "webhook_invalid" });
    // Signed correctly, but a live event in test mode:
    const liveEvent = JSON.stringify({
      id: "evt-live",
      type: "checkout.session.completed",
      created: 1_800_000_000,
      livemode: true,
      data: { object: { id: "cs_test_1" } },
    });
    const liveHeader = Stripe.webhooks.generateTestHeaderString({ payload: liveEvent, secret: SECRET });
    const otherMode = await send("POST", "/webhooks/stripe", { raw: liveEvent, headers: { "stripe-signature": liveHeader } });
    expect(otherMode.status).toBe(400);
    expect((await db().select().from(order))[0]).toMatchObject({ status: "pending_payment" });
  });
});
