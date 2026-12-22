import { beforeEach, describe, expect, it, vi } from "vitest";

// Stripe against a pretend Stripe: the SDK module is replaced, so no test can reach the real API. The
// real `webhooks` (signature check, test-header generator) and error classes are kept, so callbacks are verified for real.

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  retrieve: vi.fn(),
  refundsCreate: vi.fn(),
  refundsRetrieve: vi.fn(),
  refundsList: vi.fn(),
  clients: [] as { key: string; config: Record<string, unknown> }[],
}));

vi.mock("stripe", async (importOriginal) => {
  const mod = await importOriginal<typeof import("stripe")>();
  const RealStripe = mod.default;
  class FakeStripe {
    static webhooks = RealStripe.webhooks;
    // The real error classes: the provider tells a refusal from a time-out by them.
    static errors = RealStripe.errors;
    readonly webhooks = RealStripe.webhooks;
    readonly checkout = { sessions: { create: mocks.create, retrieve: mocks.retrieve } };
    readonly refunds = { create: mocks.refundsCreate, retrieve: mocks.refundsRetrieve, list: mocks.refundsList };
    constructor(key: string, config?: Record<string, unknown>) {
      mocks.clients.push({ key, config: config ?? {} });
    }
  }
  return { ...mod, default: FakeStripe };
});

import Stripe from "stripe";
import { ProviderRefusedError } from "../types";
import { stripeProvider } from "./stripe";

const ctx = (mode: "test" | "live" = "test") =>
  ({
    mode,
    config: {
      apiKey: mode === "live" ? "rk_live_4eC39HqLyjWDarjtT1zdp7dc" : "rk_test_4eC39HqLyjWDarjtT1zdp7dc",
      webhookSecret: "whsec_testsecret",
    },
  }) as const;

const input = {
  paymentId: "pay-1",
  amountCents: 2500,
  description: "2027-000123",
  locale: "nl" as const,
  returnUrl: "https://tickets.example/t/abc",
  callbackUrl: "https://tickets.example/api/v1/webhooks/stripe",
  now: new Date("2026-11-28T12:00:00.000Z"),
};

const session = (over: Record<string, unknown> = {}) => ({
  id: "cs_test_123",
  url: "https://checkout.stripe.com/c/pay/cs_test_123",
  expires_at: Math.floor((input.now.getTime() + 31 * 60_000) / 1000),
  status: "open",
  payment_status: "unpaid",
  ...over,
});

const webhookRequest = (event: Record<string, unknown>, secret = "whsec_testsecret", timestamp?: number) => {
  const payload = JSON.stringify(event);
  const header = Stripe.webhooks.generateTestHeaderString({ payload, secret, ...(timestamp ? { timestamp } : {}) });
  return new Request("https://tickets.example/api/v1/webhooks/stripe", {
    method: "POST",
    headers: { "stripe-signature": header },
    body: payload,
  });
};

const checkoutEvent = (type: string, over: Record<string, unknown> = {}) => ({
  id: "evt_1",
  type,
  created: 1_800_000_000,
  livemode: false,
  data: { object: { id: "cs_test_123", object: "checkout.session" } },
  ...over,
});

beforeEach(() => {
  mocks.create.mockReset();
  mocks.retrieve.mockReset();
  mocks.refundsCreate.mockReset();
  mocks.refundsRetrieve.mockReset();
  mocks.refundsList.mockReset();
  mocks.clients.length = 0;
});

describe("checkConfig", () => {
  it("wants a restricted key for the chosen environment and a whsec_ webhook secret", () => {
    expect(stripeProvider.checkConfig("test", {})).toEqual({ setting: "apiKey", reason: "missing" });
    expect(stripeProvider.checkConfig("test", { apiKey: "rk_live_4eC39HqLyjWDarjtT1zdp7dc" })).toEqual({
      setting: "apiKey",
      reason: "wrong_mode",
    });
    // A secret key (sk_…) is refused on purpose, in either environment: restricted keys only.
    expect(stripeProvider.checkConfig("test", { apiKey: "sk_test_51UgSxFCb9eY2U6e" })).toEqual({ setting: "apiKey", reason: "invalid" });
    expect(stripeProvider.checkConfig("live", { apiKey: "sk_live_51UgSxFCb9eY2U6e" })).toEqual({ setting: "apiKey", reason: "invalid" });
    expect(stripeProvider.checkConfig("live", { apiKey: "rk_test_4eC39HqLyjWDarjtT1zdp7dc" })).toEqual({
      setting: "apiKey",
      reason: "wrong_mode",
    });
    expect(stripeProvider.checkConfig("test", { apiKey: "rk_test_4eC39HqLyjWDarjtT1zdp7dc" })).toEqual({
      setting: "webhookSecret",
      reason: "missing",
    });
    expect(stripeProvider.checkConfig("test", { apiKey: "rk_test_4eC39HqLyjWDarjtT1zdp7dc", webhookSecret: "nope" })).toEqual({
      setting: "webhookSecret",
      reason: "invalid",
    });
    expect(stripeProvider.checkConfig("test", ctx("test").config)).toBeNull();
    expect(stripeProvider.checkConfig("live", ctx("live").config)).toBeNull();
  });
});

describe("createPayment", () => {
  it("creates a hosted Checkout session with one line in whole cents and the payment as idempotency key", async () => {
    mocks.create.mockResolvedValueOnce(session());
    const created = await stripeProvider.createPayment(ctx(), input);
    expect(mocks.create).toHaveBeenCalledWith(
      {
        mode: "payment",
        ui_mode: "hosted_page",
        line_items: [{ quantity: 1, price_data: { currency: "eur", unit_amount: 2500, product_data: { name: "2027-000123" } } }],
        allowed_payment_method_types: ["card", "bancontact"],
        managed_payments: { enabled: false },
        client_reference_id: "pay-1",
        success_url: "https://tickets.example/t/abc",
        cancel_url: "https://tickets.example/t/abc",
        expires_at: Math.floor((input.now.getTime() + 31 * 60_000) / 1000),
        locale: "nl",
      },
      { idempotencyKey: "pay-1" },
    );
    const expiresAt = Math.floor((input.now.getTime() + 31 * 60_000) / 1000);
    expect(created).toEqual({
      providerPaymentId: "cs_test_123",
      checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_123",
      expiresAt: new Date(expiresAt * 1000),
    });
  });

  it("pins the SDK's API version and allows no timeouts or retries", async () => {
    mocks.create.mockResolvedValueOnce(session());
    await stripeProvider.createPayment(ctx(), input);
    expect(mocks.clients).toEqual([
      { key: "rk_test_4eC39HqLyjWDarjtT1zdp7dc", config: { apiVersion: "2026-11-18.endive", timeout: 8000, maxNetworkRetries: 0 } },
    ]);
  });

  it("uses the live key in live mode", async () => {
    mocks.create.mockResolvedValueOnce(session());
    await stripeProvider.createPayment(ctx("live"), input);
    expect(mocks.clients[0]!.key).toBe("rk_live_4eC39HqLyjWDarjtT1zdp7dc");
  });

  it("fails when Stripe gives no checkout url or no expiry", async () => {
    mocks.create.mockResolvedValueOnce(session({ url: null }));
    await expect(stripeProvider.createPayment(ctx(), input)).rejects.toThrow("checkout url");
    mocks.create.mockResolvedValueOnce(session({ expires_at: null }));
    await expect(stripeProvider.createPayment(ctx(), input)).rejects.toThrow("expiry");
  });
});

describe("getStatus", () => {
  it("maps what Stripe says; only payment_status paid is paid, and reports what was charged", async () => {
    mocks.retrieve.mockResolvedValueOnce(session({ payment_status: "paid", status: "complete", amount_total: 2400, currency: "eur" }));
    expect(await stripeProvider.getStatus(ctx(), { providerPaymentId: "cs_test_123", data: {} })).toEqual({
      state: "paid",
      amountCents: 2400,
      currency: "eur",
    });
    // `complete` with an unpaid payment is still running, not paid.
    mocks.retrieve.mockResolvedValueOnce(session({ payment_status: "unpaid", status: "complete" }));
    expect(await stripeProvider.getStatus(ctx(), { providerPaymentId: "cs_test_123", data: {} })).toMatchObject({ state: "pending" });
    mocks.retrieve.mockResolvedValueOnce(session({ payment_status: "no_payment_required", status: "complete" }));
    expect(await stripeProvider.getStatus(ctx(), { providerPaymentId: "cs_test_123", data: {} })).toMatchObject({ state: "pending" });
    mocks.retrieve.mockResolvedValueOnce(session({ payment_status: "unpaid", status: "expired" }));
    expect(await stripeProvider.getStatus(ctx(), { providerPaymentId: "cs_test_123", data: {} })).toMatchObject({ state: "expired" });
    // Unknown words stay pending: never invent money.
    mocks.retrieve.mockResolvedValueOnce(session({ payment_status: "something_new", status: "something_new" }));
    expect(await stripeProvider.getStatus(ctx(), { providerPaymentId: "cs_test_123", data: {} })).toMatchObject({ state: "pending" });
    expect(mocks.retrieve).toHaveBeenCalledWith("cs_test_123");
  });
});

describe("refunds", () => {
  const refundInput = { refundId: "ref-1", providerPaymentId: "cs_test_123", amountCents: 1250, data: {} };

  it("refunds against the session's payment intent, with our refund id as idempotency key and in the metadata", async () => {
    mocks.retrieve.mockResolvedValueOnce({ payment_intent: "pi_123" });
    mocks.refundsCreate.mockResolvedValueOnce({ id: "re_1", status: "succeeded" });
    expect(await stripeProvider.refund!(ctx(), refundInput)).toEqual({ providerRefundId: "re_1", state: "done" });
    expect(mocks.refundsCreate).toHaveBeenCalledWith(
      { payment_intent: "pi_123", amount: 1250, metadata: { lidmaat_refund_id: "ref-1" } },
      { idempotencyKey: "refund:ref-1" },
    );
  });

  it("maps Stripe's refund status: succeeded is done, failed and canceled are failed, the rest is pending", async () => {
    for (const [status, state] of [
      ["succeeded", "done"],
      ["failed", "failed"],
      ["canceled", "failed"],
      ["pending", "pending"],
      ["requires_action", "pending"],
    ] as const) {
      mocks.refundsRetrieve.mockResolvedValueOnce({ id: "re_1", status });
      expect(await stripeProvider.getRefund!(ctx(), "re_1")).toEqual({ providerRefundId: "re_1", state });
    }
  });

  it("calls a request Stripe refused definitive, and anything else unknown", async () => {
    mocks.retrieve.mockResolvedValue({ payment_intent: "pi_123" });
    mocks.refundsCreate.mockRejectedValueOnce(
      new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", message: "Charge already refunded" }),
    );
    await expect(stripeProvider.refund!(ctx(), refundInput)).rejects.toBeInstanceOf(ProviderRefusedError);
    mocks.refundsCreate.mockRejectedValueOnce(new Stripe.errors.StripeConnectionError({ type: "api_error", message: "timed out" }));
    const unknown = await stripeProvider.refund!(ctx(), refundInput).catch((err: unknown) => err);
    expect(unknown).not.toBeInstanceOf(ProviderRefusedError);
    mocks.retrieve.mockResolvedValueOnce({ payment_intent: null });
    await expect(stripeProvider.refund!(ctx(), refundInput)).rejects.toBeInstanceOf(ProviderRefusedError);
  });

  it("calls a key without Refunds permission, or one Stripe does not accept, definitive", async () => {
    // Otherwise the refund would stay pending for good: checking it needs the same permission.
    mocks.retrieve.mockResolvedValue({ payment_intent: "pi_123" });
    mocks.refundsCreate.mockRejectedValueOnce(
      new Stripe.errors.StripePermissionError({
        type: "invalid_request_error",
        message: "The provided key does not have the required permissions",
      }),
    );
    await expect(stripeProvider.refund!(ctx(), refundInput)).rejects.toBeInstanceOf(ProviderRefusedError);
    mocks.retrieve.mockRejectedValueOnce(
      new Stripe.errors.StripeAuthenticationError({ type: "invalid_request_error", message: "Invalid API Key" }),
    );
    await expect(stripeProvider.refund!(ctx(), refundInput)).rejects.toBeInstanceOf(ProviderRefusedError);
  });

  it("finds our refund by its metadata, or null when Stripe never made it", async () => {
    mocks.retrieve.mockResolvedValue({ payment_intent: { id: "pi_123" } });
    const list = (items: object[]) => ({
      async *[Symbol.asyncIterator]() {
        yield* items;
      },
    });
    mocks.refundsList.mockReturnValueOnce(
      list([
        { id: "re_0", status: "succeeded", metadata: {} },
        { id: "re_1", status: "pending", metadata: { lidmaat_refund_id: "ref-1" } },
      ]),
    );
    expect(await stripeProvider.findRefund!(ctx(), { refundId: "ref-1", providerPaymentId: "cs_test_123" })).toEqual({
      providerRefundId: "re_1",
      state: "pending",
    });
    expect(mocks.refundsList).toHaveBeenCalledWith({ payment_intent: "pi_123", limit: 100 });
    mocks.refundsList.mockReturnValueOnce(list([]));
    expect(await stripeProvider.findRefund!(ctx(), { refundId: "ref-1", providerPaymentId: "cs_test_123" })).toBeNull();
  });
});

describe("handleCallback", () => {
  it("accepts a signed event and keeps only the allowed fields", async () => {
    const event = await stripeProvider.handleCallback(ctx(), webhookRequest(checkoutEvent("checkout.session.completed")));
    expect(event).toEqual({
      externalEventId: "evt_1",
      providerPaymentId: "cs_test_123",
      payload: { eventId: "evt_1", type: "checkout.session.completed", created: 1_800_000_000, livemode: false, sessionId: "cs_test_123" },
    });
  });

  it("accepts all four handled event types", async () => {
    for (const type of [
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "checkout.session.async_payment_failed",
      "checkout.session.expired",
    ]) {
      await expect(stripeProvider.handleCallback(ctx(), webhookRequest(checkoutEvent(type)))).resolves.toMatchObject({
        externalEventId: "evt_1",
        providerPaymentId: "cs_test_123",
      });
    }
  });

  it("returns null for a genuine event that is not ours", async () => {
    await expect(stripeProvider.handleCallback(ctx(), webhookRequest(checkoutEvent("payment_intent.succeeded")))).resolves.toBeNull();
  });

  it("refuses a wrong, missing or too old signature, and a changed body", async () => {
    await expect(
      stripeProvider.handleCallback(ctx(), webhookRequest(checkoutEvent("checkout.session.completed"), "whsec_other")),
    ).rejects.toThrow("signature");
    const noHeader = new Request("https://tickets.example/api/v1/webhooks/stripe", { method: "POST", body: "{}" });
    await expect(stripeProvider.handleCallback(ctx(), noHeader)).rejects.toThrow("stripe-signature");
    const tooOld = Math.floor(Date.now() / 1000) - 400; // the default tolerance is 5 minutes
    await expect(
      stripeProvider.handleCallback(ctx(), webhookRequest(checkoutEvent("checkout.session.completed"), "whsec_testsecret", tooOld)),
    ).rejects.toThrow("signature");
    const payload = JSON.stringify(checkoutEvent("checkout.session.completed"));
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_testsecret" });
    const tampered = new Request("https://tickets.example/api/v1/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": header },
      body: payload.replace("cs_test_123", "cs_test_999"),
    });
    await expect(stripeProvider.handleCallback(ctx(), tampered)).rejects.toThrow("signature");
  });

  it("refuses an event from the other environment", async () => {
    await expect(
      stripeProvider.handleCallback(ctx("test"), webhookRequest(checkoutEvent("checkout.session.completed", { livemode: true }))),
    ).rejects.toThrow("other environment");
    await expect(
      stripeProvider.handleCallback(ctx("live"), webhookRequest(checkoutEvent("checkout.session.completed", { livemode: false }))),
    ).rejects.toThrow("other environment");
  });
});
