import { OpenAPIHono, z } from "@hono/zod-openapi";
import { Hono } from "hono";
import { ROUTES } from "@/core/constants";
import { DomainError } from "@/core/errors";
import { TOKEN_PATTERN } from "@/core/orders";
import { PAYMENT_GRACE_MS, PAYMENT_STATUSES } from "@/core/payments";
import { normalizeEmail } from "@/core/text";
import { env } from "@/env";
import { logger } from "@/server/logger";
import {
  configuredProvider,
  handleProviderEvent,
  refreshOrderPayments,
  simulateTestOutcome,
  startPayment,
  type StartedPayment,
} from "@/modules/payments";
import { renameOwnTicket, sendLostTickets } from "@/modules/orders";
import { AttendeeNameSchema, defineRoute, iso, orNull } from "../kit";
import { PUBLIC_LIMITS, countPerIp, limitPerIp, networkHolds } from "../middleware";

// Paying an order (design doc 02 §2.10): the buyer starts a payment with the order's secret; the provider
// calls back on /webhooks/<provider>. Providers decide how they talk, so that route (and the test
// provider's screen) is not part of the documented API.

const PaymentSchema = z
  .object({
    status: z.enum(PAYMENT_STATUSES),
    checkoutUrl: orNull(z.string()).openapi({ description: "Where the buyer pays: open it." }),
    qrPayload: orNull(z.string()).openapi({ description: "What the QR code for the banking app holds, when the provider has one." }),
    expiresAt: orNull(z.iso.datetime()).openapi({ description: "When the payment runs out; the seats stay held until then." }),
  })
  .openapi("Payment");

const startRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("payment-start", PUBLIC_LIMITS.paymentStart),
  tag: "Cart",
  method: "post",
  path: "/orders/{token}/payments",
  summary: "Start paying an order",
  description:
    "Starts a payment for the order with this secret, or returns the one that is still open (a second click does not make a second payment). " +
    "While it is open the order keeps its seats until the payment runs out.",
  params: z.object({
    token: z
      .string()
      .regex(TOKEN_PATTERN)
      .openapi({ param: { name: "token", in: "path" } }),
  }),
  ok: [200, "The payment to open", PaymentSchema],
  errors: ["order_not_found", "order_not_payable", "payments_unavailable", "payment_provider_error"],
});

const refreshRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("paymentRefresh", PUBLIC_LIMITS.paymentRefresh),
  tag: "Cart",
  method: "post",
  path: "/orders/{token}/payments/refresh",
  summary: "Ask the provider again about this order's open payment",
  description:
    "Checks the payments of this order that are still open or pending with the provider (a webhook may have been missed) and applies what it says. " +
    "Answers the latest payment of the order. The order page calls this once when it is opened while a payment is running.",
  params: z.object({
    token: z
      .string()
      .regex(TOKEN_PATTERN)
      .openapi({ param: { name: "token", in: "path" } }),
  }),
  ok: [200, "The latest payment after checking", PaymentSchema],
  errors: ["order_not_found", "payment_not_found", "payment_provider_error"],
});

const renameRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("ticketRename", PUBLIC_LIMITS.ticketRename),
  tag: "Cart",
  method: "put",
  path: "/orders/{token}/tickets/{code}/name",
  summary: "Change the name on a ticket of this order",
  description:
    "For ticket types whose names the buyer may change (`buyerCanRename`), until the ticket is scanned or its entry begins. Its QR code stays the same.",
  params: z.object({
    token: z
      .string()
      .regex(TOKEN_PATTERN)
      .openapi({ param: { name: "token", in: "path" } }),
    code: z
      .string()
      .max(100)
      .openapi({ param: { name: "code", in: "path" } }),
  }),
  body: z.object({ name: AttendeeNameSchema.min(1) }),
  ok: [204, "Changed"],
  errors: ["invalid_request", "order_not_found", "ticket_not_renameable"],
});

const lostTicketsRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("lost-tickets", PUBLIC_LIMITS.lostTickets, { inTests: false }),
  tag: "Cart",
  method: "post",
  path: "/orders/lost-tickets",
  summary: "Send lost tickets again",
  description:
    "Mails the tickets of every order with this address for a date that is still to come, to that address. The answer is always the " +
    "same: it does not tell whether there is an order. An address gets a few of these an hour.",
  body: z.object({ email: z.string().trim().pipe(z.email().max(254)) }).openapi("LostTickets"),
  ok: [202, "Asked for; a mail goes out when there is an order"],
  errors: ["invalid_request", "too_many_requests"],
});

const absolute = (path: string) => `${env().APP_URL ?? ""}${path}`;

const paymentJson = (p: StartedPayment) => ({
  status: p.status,
  checkoutUrl: p.checkoutUrl,
  qrPayload: p.qrPayload,
  expiresAt: p.expiresAt ? iso(p.expiresAt) : null,
});

export const paymentRoutes = new OpenAPIHono()
  .openapi(startRoute, async (c) => {
    const { token } = c.req.valid("param");
    const p = await startPayment(token, (t) => absolute(ROUTES.order(t)));
    // The order's token is its basket's: the seats stay counted for that network as long as the payment holds them.
    if (p.expiresAt) networkHolds.extend(token, new Date(p.expiresAt.getTime() + PAYMENT_GRACE_MS));
    return c.json(paymentJson(p), 200);
  })
  .openapi(renameRoute, async (c) => {
    const { token, code } = c.req.valid("param");
    await renameOwnTicket(token, code, c.req.valid("json").name);
    return c.body(null, 204);
  })
  .openapi(lostTicketsRoute, (c) => {
    // Not awaited: how long the answer takes would tell whether there is an order.
    sendLostTickets(normalizeEmail(c.req.valid("json").email)).catch((err: unknown) => logger.error({ err }, "lost tickets: not sent"));
    return c.body(null, 202);
  })
  .openapi(refreshRoute, async (c) => {
    const { token } = c.req.valid("param");
    return c.json(paymentJson(await refreshOrderPayments(token)), 200);
  });

const refusedCallbacks = countPerIp("webhook-refused", PUBLIC_LIMITS.webhookRefused);

export const webhookRoutes = new Hono()
  // A provider's callback: read and checked by the provider's own module, kept once, then the
  // payment's status is asked from the provider again. The answer says nothing about the payment.
  // Only refused callbacks count against the sender (countPerIp): a genuine one is never refused for being one too many.
  .post("/webhooks/:provider", async (c) => {
    const headers = c.req.raw.headers;
    refusedCallbacks.refuseWhenOver(headers);
    const configured = await configuredProvider(c.req.param("provider"));
    if (!configured) {
      refusedCallbacks.count(headers);
      throw new DomainError("webhook_invalid");
    }
    const { provider, ctx } = configured;
    const event = await provider.handleCallback(ctx, c.req.raw).catch((err: unknown) => {
      logger.warn({ err, provider: provider.id }, "a payment callback was refused");
      refusedCallbacks.count(headers);
      throw new DomainError("webhook_invalid");
    });
    // null: genuine, but not for Lidmaat (e.g. another payment in the same account): 200, nothing kept.
    if (!event) return c.json({ result: "ignored" }, 200);
    return c.json({ result: await handleProviderEvent(provider.id, event) }, 200);
  })
  // The test provider's payment screen: what the "bank" does. Only with TEST_PAYMENTS (never in production).
  .post("/test-payments/:id/:outcome", async (c) => c.json(await simulateTestOutcome(c.req.param("id"), c.req.param("outcome")), 200));
