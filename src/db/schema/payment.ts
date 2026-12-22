import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { PAYMENT_MODES, PAYMENT_PROVIDERS, PAYMENT_STATUSES, REFUND_MODES, REFUND_STATUSES } from "@/core/payments";
import { user } from "./auth";
import { id, timestamps } from "./columns";
import { order } from "./order";

export const paymentProvider = pgEnum("payment_provider", PAYMENT_PROVIDERS);
export const paymentStatus = pgEnum("payment_status", PAYMENT_STATUSES);

// One attempt to pay an order (design doc 03 §payment); an order can have several (the first failed).
// What the provider says is the truth, but only after asking it again: see src/modules/payments.
export const payment = pgTable(
  "payment",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => order.id),
    provider: paymentProvider("provider").notNull(),
    method: text("method"),
    // Where the buyer pays: a link (and, later, the QR content for the app).
    checkoutUrl: text("checkout_url"),
    qrPayload: text("qr_payload"),
    // When the provider lets the payment run out; the seats stay held until then.
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    providerPaymentId: text("provider_payment_id"),
    amountCents: integer("amount_cents").notNull(),
    status: paymentStatus("status").notNull().default("open"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    // When the provider last gave an end status (paid/failed/expired/cancelled) for this payment; null while
    // it is still busy or while only we ended it (expireCarts, cancelling). The reconcile job uses it.
    providerSettledAt: timestamp("provider_settled_at", { withTimezone: true }),
    // Cash at the box office: who took the money.
    receivedByUserId: uuid("received_by_user_id").references(() => user.id, { onDelete: "set null" }),
    // The provider's last word, for whoever has to find out what happened.
    providerData: jsonb("provider_data").$type<Record<string, unknown>>().notNull().default({}),
    ...timestamps,
  },
  (t) => [
    index("payment_order_idx").on(t.orderId),
    // The few payments someone has to look at (money after the order ran out, …): the admin's attention filter.
    index("payment_needs_attention_idx")
      .on(t.orderId)
      .where(sql`${t.providerData}->>'needsAttention' = 'true'`),
    uniqueIndex("payment_provider_payment_unique")
      .on(t.provider, t.providerPaymentId)
      .where(sql`${t.providerPaymentId} is not null`),
    check("payment_amount", sql`${t.amountCents} > 0`),
    check("payment_paid_at", sql`(${t.status} = 'paid') = (${t.paidAt} is not null)`),
  ],
);

export const refundStatus = pgEnum("refund_status", REFUND_STATUSES);
export const refundMode = pgEnum("refund_mode", REFUND_MODES);

// Money of a payment that went back to the buyer (design doc 03 §refund). Paid back by a person outside Lidmaat and only
// recorded here (mode manual, status done), or through the provider's API (mode api): written down `pending` before
// the provider is asked, then `done` or `failed` (src/modules/orders/refunds.ts). When the provider cannot be asked,
// a person settles it after checking the provider's dashboard (settleRefundByHand).
export const refund = pgTable(
  "refund",
  {
    id: id(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payment.id),
    amountCents: integer("amount_cents").notNull(),
    status: refundStatus("status").notNull().default("done"),
    mode: refundMode("mode").notNull().default("manual"),
    providerRefundId: text("provider_refund_id"),
    // The last time the provider answered about this refund (mode api). A pending refund it has not answered about for
    // a while needs a person (src/modules/orders/refunds.ts, refundNeedsAttention).
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    reason: text("reason"),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("refund_payment_idx").on(t.paymentId),
    // A provider's refund is recorded once.
    uniqueIndex("refund_provider_refund_unique")
      .on(t.providerRefundId)
      .where(sql`${t.providerRefundId} is not null`),
    // The reconcile job looks for these.
    index("refund_pending_idx")
      .on(t.createdAt)
      .where(sql`${t.status} = 'pending'`),
    check("refund_amount", sql`${t.amountCents} > 0`),
  ],
);

// What a provider sent us, once: a message that arrives twice changes nothing the second time.
export const webhookEvent = pgTable(
  "webhook_event",
  {
    id: id(),
    provider: paymentProvider("provider").notNull(),
    // The provider's own id of the message (for Bancontact Pay the `jti` of the callback).
    externalId: text("external_id").notNull(),
    payload: jsonb("payload").$type<unknown>().notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    error: text("error"),
  },
  (t) => [uniqueIndex("webhook_event_unique").on(t.provider, t.externalId)],
);

export const paymentProviderMode = pgEnum("payment_provider_mode", PAYMENT_MODES);

// How the organization is connected to a provider (design doc 03 §payment_provider_account): one account
// per provider. The secret settings (API keys) are sealed (src/server/seal.ts) and never leave the
// server; the others are in `settings`.
export const paymentProviderAccount = pgTable(
  "payment_provider_account",
  {
    id: id(),
    provider: paymentProvider("provider").notNull(),
    mode: paymentProviderMode("mode").notNull().default("test"),
    // Switched on: new payments go here. A switched-off account still handles the payments it has.
    enabled: boolean("enabled").notNull().default(false),
    settings: jsonb("settings").$type<Record<string, string>>().notNull().default({}),
    credentialsSealed: text("credentials_sealed"),
    ...timestamps,
  },
  (t) => [uniqueIndex("payment_provider_account_provider_unique").on(t.provider)],
);
