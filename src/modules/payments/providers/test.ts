import { randomUUID } from "node:crypto";
import { DEFAULT_PAYMENT_MINUTES, type ProviderPaymentState } from "@/core/payments";
import type { PaymentProviderModule, ProviderStatus } from "../types";

// A stand-in provider for development and tests: the buyer "pays" on a screen of our own
// (`/pay/test/<id>`) by choosing the outcome. It never exists in production (see the registry).
// Its "bank" is the payment's own `provider_data`: `testState` is what the bank would say.

export const TEST_STATES = ["paid", "failed", "cancelled"] as const;

export const testProvider: PaymentProviderModule = {
  id: "test",
  settings: [],
  checkConfig: () => null,

  async createPayment(_ctx, { returnUrl, now }) {
    const providerPaymentId = `test_${randomUUID()}`;
    return {
      providerPaymentId,
      checkoutUrl: `/pay/test/${providerPaymentId}`,
      expiresAt: new Date(now.getTime() + DEFAULT_PAYMENT_MINUTES * 60_000),
      data: { returnUrl, testState: "pending" satisfies ProviderPaymentState },
    };
  },

  async getStatus(_ctx, { data }): Promise<ProviderStatus> {
    const s = data.testState;
    const state: ProviderPaymentState = s === "paid" || s === "failed" || s === "cancelled" || s === "expired" ? s : "pending";
    // The test bank charges what was asked unless a test says otherwise (`testAmountCents`).
    return { state, amountCents: typeof data.testAmountCents === "number" ? data.testAmountCents : null, currency: null };
  },

  async handleCallback(_ctx, request) {
    const body = (await request.json()) as { providerPaymentId?: unknown };
    if (typeof body.providerPaymentId !== "string") throw new Error("no providerPaymentId");
    return { externalEventId: randomUUID(), providerPaymentId: body.providerPaymentId, payload: body };
  },
};
