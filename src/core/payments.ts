import { splitCents } from "./money";

// Payments (design doc 02 §2.10, design doc 03 §payment): the words every provider and page share.

/** `test` is a stand-in that pays on a screen of our own: development and tests only, never in production. */
export const PAYMENT_PROVIDERS = ["bancontact_pay", "mollie", "stripe", "bank_transfer", "cash", "card_terminal", "free", "test"] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export const PAYMENT_STATUSES = ["open", "pending", "paid", "failed", "expired", "cancelled"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** A payment that can still turn into money (the buyer may be paying right now). */
export const paymentLive = (status: PaymentStatus): boolean => status === "open" || status === "pending";

/** What a provider says about a payment; `paid` is the only one that moves money. */
export type ProviderPaymentState = "pending" | "paid" | "failed" | "expired" | "cancelled";

/** How long a started payment stays open when the provider does not say, in minutes. */
export const DEFAULT_PAYMENT_MINUTES = 15;

/**
 * How long the seats of an order stay held after its payment's own end (`payment.expiresAt`): the provider may
 * still be settling (a webhook on its way, a slow status answer), so the hold is `payment.expiresAt` plus this
 * grace. The grace is not extra time to pay: no new payment is started within it.
 */
export const PAYMENT_GRACE_MS = 3 * 60_000;

/** Test or live: what a provider's account is connected to (the provider has separate environments). */
export const PAYMENT_MODES = ["test", "live"] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

/**
 * The order providers are tried in when several are switched on (until buyers can choose how they pay).
 * Stripe is first: the Bancontact Pay module stays, but its direct API has no access for now.
 * `test` is not here: it only stands in when no real provider is switched on, outside production.
 */
export const PROVIDER_PREFERENCE = ["stripe", "bancontact_pay", "mollie"] as const satisfies readonly PaymentProvider[];

export const REFUND_STATUSES = ["pending", "done", "failed"] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

/** `manual`: paid back outside Lidmaat (the provider's portal, a bank transfer) and only recorded here; `api`: through the provider's API. */
export const REFUND_MODES = ["manual", "api"] as const;
export type RefundMode = (typeof REFUND_MODES)[number];

/**
 * How long a pending refund through the provider may go without an answer from the provider before it needs a person.
 * The reconcile job asks every minute, and a provider that is still paying back (a Bancontact refund can take days)
 * answers each time; only one it cannot ask (the account removed, the key changed) goes this long without one.
 */
export const REFUND_ATTENTION_AFTER_MS = 60 * 60 * 1000;

/**
 * Whether a refund needs a person: through the provider, still pending, and the provider has not answered about it for
 * REFUND_ATTENTION_AFTER_MS (since it was made, when it never did). Its amount stays reserved until someone checks the
 * provider's dashboard and settles it by hand.
 */
export function refundNeedsAttention(
  r: { status: RefundStatus; mode: RefundMode; createdAt: Date; checkedAt: Date | null },
  now: Date,
): boolean {
  if (r.status !== "pending" || r.mode !== "api") return false;
  return now.getTime() - (r.checkedAt ?? r.createdAt).getTime() > REFUND_ATTENTION_AFTER_MS;
}

/** What each ticket of an order line cost, to the cent: the line over its (family) tickets, and a family ticket over its `persons`. */
export const ticketShares = (totalCents: number, quantity: number, persons: number): number[] =>
  splitCents(totalCents, quantity / persons).flatMap((cents) => splitCents(cents, persons));

/** One line of an order, to know what it is still worth: it loses the value of its cancelled tickets (or extras), by their place in the line. */
export type KeptLine = { quantity: number; totalCents: number; persons: number; cancelled: readonly number[] };

/**
 * What an order keeps of the money paid for it (design doc 03 §10, invariant 4): for a confirmed order what it cost less
 * its cancelled tickets and extras, for any other order nothing.
 */
export function keptCents(confirmed: boolean, lines: readonly KeptLine[]): number {
  if (!confirmed) return 0;
  const kept = lines.flatMap((l) => ticketShares(l.totalCents, l.quantity, l.persons).filter((_, i) => !l.cancelled.includes(i)));
  return kept.reduce((sum, cents) => sum + cents, 0);
}

export type OrderMoney = { keptCents: number; paidCents: number; refundedCents: number };

const surplusCents = (o: OrderMoney) => o.paidCents - o.refundedCents - o.keptCents;

/**
 * How much of one payment can still be paid back: what is left of it, as long as the order still keeps what it is
 * worth (`keptCents`). After cancelling a ticket its value can go back; when the buyer paid twice, the second payment.
 */
export function refundableCents(
  thePayment: { status: PaymentStatus; amountCents: number; refundedCents: number },
  theOrder: OrderMoney,
): number {
  if (thePayment.status !== "paid") return 0;
  return Math.max(0, Math.min(thePayment.amountCents - thePayment.refundedCents, surplusCents(theOrder)));
}

/** How much can go back over all payments together: each may have room for the same surplus (paid twice). */
export const refundableTotal = (perPayment: readonly number[], theOrder: OrderMoney): number =>
  Math.max(
    0,
    Math.min(
      perPayment.reduce((sum, cents) => sum + cents, 0),
      surplusCents(theOrder),
    ),
  );
