import { type Locale } from "@/core/locale";
import { type PaymentMode, type PaymentProvider, type ProviderPaymentState, type RefundStatus } from "@/core/payments";

// The contract every payment provider implements (design doc 02 §2.10). The rest of the system (orders,
// pages, the API) knows only this; a provider is one file in `providers/` and one line in the registry.
// Bancontact Pay is the first; Mollie, Stripe and others fit the same shape.

/** What a provider is given on every call: where it is connected to, and the organization's settings for it. */
export type ProviderContext = {
  mode: PaymentMode;
  /** The settings the organization entered (`secret` ones unsealed); keys are the provider's `settings`. */
  config: Readonly<Record<string, string>>;
};

type CreatePaymentInput = {
  /** Our own id of the payment: providers that want a reference can use it. */
  paymentId: string;
  amountCents: number;
  /** What the buyer sees on the bank statement or in the app: the order number. */
  description: string;
  locale: Locale;
  /** Where the buyer goes after paying (an absolute address when the provider needs one). */
  returnUrl: string;
  /** Where the provider calls back; null when the instance does not know its own address (development). */
  callbackUrl: string | null;
  now: Date;
};

type CreatedPayment = {
  providerPaymentId: string;
  /** A link the buyer opens to pay (on a phone: the app). */
  checkoutUrl?: string;
  /** What the QR code for the banking app holds, when the provider has one. */
  qrPayload?: string;
  /** When the provider lets the payment run out. */
  expiresAt: Date;
  /** What to keep of the provider's answer. */
  data?: Record<string, unknown>;
};

export type CallbackEvent = {
  /** The provider's id of this message: the same message twice has the same id. */
  externalEventId: string;
  providerPaymentId: string;
  /** What arrived, kept as it came. */
  payload: unknown;
};

/** Why a provider's settings are not good enough, and which setting is the problem. */
export type ConfigProblem = {
  setting: string;
  /** `missing`: not filled in; `invalid`: filled in but not well-formed; `wrong_mode`: not for this `mode` (test/live). */
  reason: "missing" | "invalid" | "wrong_mode";
};

/** One setting the organization fills in for a provider. */
type ProviderSetting = {
  key: string;
  /** Sealed in the database and never shown again; the organization can only replace it. */
  secret: boolean;
};

/**
 * What a provider says about a payment. `amountCents` and `currency` are what it says was charged;
 * null when the provider does not tell (then nothing is checked against them).
 */
export type ProviderStatus = { state: ProviderPaymentState; amountCents: number | null; currency: string | null };

/** A refund as the provider sees it: still running (`pending`), the money went back (`done`), or it did not (`failed`). */
export type ProviderRefund = { providerRefundId: string; state: RefundStatus };

/**
 * The provider said no to a refund, for good (e.g. more than is left, a payment that cannot be refunded).
 * Anything else a provider throws (a time-out, a 5xx) leaves the outcome unknown: the money may have gone.
 */
export class ProviderRefusedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ProviderRefusedError";
  }
}

export interface PaymentProviderModule {
  id: PaymentProvider;
  /** The settings this provider needs, so the settings screen is built from them. */
  settings: readonly ProviderSetting[];
  /** The least it takes for one payment; left out: one cent. */
  minAmountCents?: number;
  /** Whether these settings are complete and well-formed for this `mode`: what is wrong when not (shown to the organization). */
  checkConfig(mode: PaymentMode, config: Readonly<Record<string, string>>): ConfigProblem | null;
  createPayment(ctx: ProviderContext, input: CreatePaymentInput): Promise<CreatedPayment>;
  /** Asks the provider what became of a payment. A callback is never believed on its own word: this is. */
  getStatus(ctx: ProviderContext, payment: { providerPaymentId: string; data: Record<string, unknown> }): Promise<ProviderStatus>;
  /**
   * Pays (part of) a payment back through the provider. Optional: without it, refunds are manual —
   * paid back in the provider's own portal and only recorded here. `refundId` is our own refund row:
   * the provider must treat a second call with the same id as the same refund (an idempotency key), so
   * asking again after a time-out never pays back twice. Throws `ProviderRefusedError` when the provider
   * definitively refused; any other error means the outcome is unknown.
   */
  refund?(
    ctx: ProviderContext,
    input: { refundId: string; providerPaymentId: string; amountCents: number; data: Record<string, unknown> },
  ): Promise<ProviderRefund>;
  /** What became of a refund the provider accepted earlier (it may still be running). Required with `refund`. */
  getRefund?(ctx: ProviderContext, providerRefundId: string): Promise<ProviderRefund>;
  /**
   * The refund made for our `refundId`, when we never heard its answer; null when the provider never made it. Required
   * with `refund`: the reconcile job uses it to settle a refund whose request timed out, without paying back again.
   */
  findRefund?(ctx: ProviderContext, input: { refundId: string; providerPaymentId: string }): Promise<ProviderRefund | null>;
  /**
   * Reads an incoming callback and checks it is genuine; throws when it is not. `null` when the message is
   * genuine but not for Lidmaat (another payment in the same account): the caller answers 200 and keeps nothing.
   */
  handleCallback(ctx: ProviderContext, request: Request): Promise<CallbackEvent | null>;
}
