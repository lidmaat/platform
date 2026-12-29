import Stripe from "stripe";
import type { RefundStatus } from "@/core/payments";
import {
  type CallbackEvent,
  type PaymentProviderModule,
  type ProviderContext,
  type ProviderRefund,
  ProviderRefusedError,
  type ProviderStatus,
} from "../types";

/**
 * Whether Stripe turned a refund request down before doing anything, so asking again changes nothing: a request it
 * refused (already refunded, more than is left, a missing payment), and a key it does not accept or that may not
 * refund (a restricted key made before refunding through Lidmaat existed has no Refunds permission). A time-out, a
 * connection error, a 5xx or an idempotency clash leave the outcome unknown.
 */
function refusedForGood(err: unknown): err is Stripe.errors.StripeError {
  return (
    err instanceof Stripe.errors.StripeInvalidRequestError ||
    err instanceof Stripe.errors.StripeCardError ||
    err instanceof Stripe.errors.StripePermissionError ||
    err instanceof Stripe.errors.StripeAuthenticationError
  );
}

/** Stripe's refund status as ours: `succeeded` is money back, `failed`/`canceled` is not, the rest is still running. */
function refundState(status: string | null): RefundStatus {
  if (status === "succeeded") return "done";
  if (status === "failed" || status === "canceled") return "failed";
  return "pending";
}

// Stripe, the first online provider (design doc 02 §2.10): the buyer pays on Stripe's own Checkout page
// (`ui_mode: "hosted_page"`) — no card fields in Lidmaat — with card or Bancontact. Every organization
// connects its own Stripe account (no Stripe Connect): a restricted API key and a webhook secret, both
// sealed in the database and only ever replaced. Everything Stripe-specific (SDK, statuses, event names,
// key shapes) lives in this file; nothing elsewhere may branch on `provider === "stripe"`.

/**
 * The API version of the installed SDK, pinned: `Stripe.LatestApiVersion` is the SDK's own literal, so an
 * SDK upgrade that changes the version is a compile error here, not a silent behaviour change.
 */
const API_VERSION = "2026-12-16.endive" as const satisfies Stripe.LatestApiVersion;

/** Stripe requires at least 30 minutes for a Checkout Session; the extra minute covers clock skew. */
const SESSION_MINUTES = 31;

/** Our calls stay short: a Stripe error or time-out is never the same as a failed payment. */
const TIMEOUT_MS = 8_000;

const client = (ctx: ProviderContext) =>
  new Stripe(ctx.config.apiKey!, {
    apiVersion: API_VERSION,
    timeout: TIMEOUT_MS,
    // One attempt: START_WAIT_MS is 20 s and Checkout waits at most 10 s for a webhook, while Stripe's
    // default would be 80 s plus a retry.
    maxNetworkRetries: 0,
  });

/** The events we act on (snapshot events, not thin events); anything else is genuine but not ours. */
const HANDLED_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
] as const;

export const stripeProvider: PaymentProviderModule = {
  id: "stripe",
  // https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts
  minAmountCents: 50,
  settings: [
    { key: "apiKey", secret: true },
    { key: "webhookSecret", secret: true },
  ],
  checkConfig: (mode, config) => {
    const key = config.apiKey?.trim();
    if (!key) return { setting: "apiKey", reason: "missing" };
    // Restricted keys only, on purpose (a leaked key can do less damage): rk_test_… in test, rk_live_…
    // in live. A restricted key of the other environment is the wrong mode; a secret key (sk_…) or
    // anything else is simply not accepted.
    const wanted = mode === "live" ? "rk_live_" : "rk_test_";
    const otherEnvironment = mode === "live" ? "rk_test_" : "rk_live_";
    if (key.startsWith(otherEnvironment)) return { setting: "apiKey", reason: "wrong_mode" };
    if (!key.startsWith(wanted)) return { setting: "apiKey", reason: "invalid" };
    const secret = config.webhookSecret?.trim();
    if (!secret) return { setting: "webhookSecret", reason: "missing" };
    if (!secret.startsWith("whsec_")) return { setting: "webhookSecret", reason: "invalid" };
    return null;
  },

  async createPayment(ctx, input) {
    const session = await client(ctx).checkout.sessions.create(
      {
        mode: "payment",
        ui_mode: "hosted_page",
        // One line with the total: Lidmaat computes the prices and keeps the tickets. No tax, discounts
        // or shipping at Stripe, and the amount cannot change on the Checkout page.
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: "eur",
              unit_amount: input.amountCents,
              product_data: { name: input.description },
            },
          },
        ],
        // Only filters which methods Stripe offers this buyer; it switches nothing on in the account.
        allowed_payment_method_types: ["card", "bancontact"],
        // Managed Payments (on by default on some accounts) refuses allowed_payment_method_types; we do
        // not use it, so it is off for this request.
        managed_payments: { enabled: false },
        client_reference_id: input.paymentId,
        success_url: input.returnUrl,
        cancel_url: input.returnUrl,
        // Whole seconds; Stripe wants at least 30 minutes and at most 24 hours.
        expires_at: Math.floor((input.now.getTime() + SESSION_MINUTES * 60_000) / 1000),
        locale: input.locale,
      },
      { idempotencyKey: input.paymentId },
    );
    if (!session.url) throw new Error("Stripe returned a session without a checkout url");
    if (!session.expires_at) throw new Error("Stripe returned a session without an expiry");
    return {
      providerPaymentId: session.id,
      checkoutUrl: session.url,
      expiresAt: new Date(session.expires_at * 1000),
      // Nothing of the session itself is kept: it can hold personal data and the return url with the
      // order's secret token.
    };
  },

  async getStatus(ctx, { providerPaymentId }): Promise<ProviderStatus> {
    const session = await client(ctx).checkout.sessions.retrieve(providerPaymentId);
    // `complete` does not mean paid (the payment can still be running) and a refused card is not a
    // failed payment while the session is open; `no_payment_required` is never paid. Unknown values
    // stay pending: never invent money.
    const state =
      session.payment_status === "paid" ? ("paid" as const) : session.status === "expired" ? ("expired" as const) : ("pending" as const);
    return { state, amountCents: session.amount_total ?? null, currency: session.currency ?? null };
  },

  async refund(ctx, { refundId, providerPaymentId, amountCents }): Promise<ProviderRefund> {
    try {
      // The PaymentIntent lives on the Checkout Session; a refund always goes against it.
      const session = await client(ctx).checkout.sessions.retrieve(providerPaymentId);
      if (!session.payment_intent) throw new ProviderRefusedError("the session has no payment intent to refund");
      const paymentIntent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent.id;
      // Our refund id is the idempotency key: asked again (after a time-out), Stripe answers the same refund.
      const refund = await client(ctx).refunds.create(
        { payment_intent: paymentIntent, amount: amountCents, metadata: { lidmaat_refund_id: refundId } },
        { idempotencyKey: `refund:${refundId}` },
      );
      return { providerRefundId: refund.id, state: refundState(refund.status) };
    } catch (err) {
      if (refusedForGood(err)) throw new ProviderRefusedError(err.message, { cause: err });
      throw err;
    }
  },

  async getRefund(ctx, providerRefundId): Promise<ProviderRefund> {
    const refund = await client(ctx).refunds.retrieve(providerRefundId);
    return { providerRefundId: refund.id, state: refundState(refund.status) };
  },

  async findRefund(ctx, { refundId, providerPaymentId }): Promise<ProviderRefund | null> {
    const session = await client(ctx).checkout.sessions.retrieve(providerPaymentId);
    if (!session.payment_intent) return null;
    const paymentIntent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent.id;
    // A payment has a handful of refunds at most; ours carries its id in the metadata.
    for await (const refund of client(ctx).refunds.list({ payment_intent: paymentIntent, limit: 100 })) {
      if (refund.metadata?.lidmaat_refund_id === refundId) return { providerRefundId: refund.id, state: refundState(refund.status) };
    }
    return null;
  },

  async handleCallback(ctx, request): Promise<CallbackEvent | null> {
    // The raw body, read once and unchanged: the signature is over these exact bytes.
    const body = await request.text();
    const signature = request.headers.get("stripe-signature");
    if (!signature) throw new Error("no stripe-signature header");
    let event: Stripe.Event;
    try {
      event = client(ctx).webhooks.constructEvent(body, signature, ctx.config.webhookSecret!);
    } catch {
      throw new Error("the signature does not match");
    }
    // An event from the other environment (test events in live, or the other way round) is refused.
    if (event.livemode !== (ctx.mode === "live")) throw new Error("the event is for the other environment");
    if (!(HANDLED_EVENTS as readonly string[]).includes(event.type)) return null;
    const session = event.data.object as Stripe.Checkout.Session;
    if (!session.id) throw new Error("the event carries no session");
    // Only these fields are kept of the event: the full session can hold personal data and the return
    // url with the order's secret token.
    return {
      externalEventId: event.id,
      providerPaymentId: session.id,
      payload: {
        eventId: event.id,
        type: event.type,
        created: event.created,
        livemode: event.livemode,
        sessionId: session.id,
      },
    };
  },
};
