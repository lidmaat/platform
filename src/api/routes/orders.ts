import { OpenAPIHono, z } from "@hono/zod-openapi";
import { ROUTES } from "@/core/constants";
import { DomainError } from "@/core/errors";
import { can } from "@/core/security/permissions";
import { MAX_PRICE_CENTS } from "@/core/money";
import { ORDER_CHANNELS, ORDER_STATUSES, TICKET_STATUSES } from "@/core/orders";
import { PAYMENT_PROVIDERS, PAYMENT_STATUSES, REFUND_MODES, REFUND_STATUSES } from "@/core/payments";
import {
  ANONYMOUS_BUYER,
  BOX_OFFICE_PAYMENTS,
  cancelImpact,
  cancelOrder,
  cancelPerformance,
  getOrderDetail,
  listOrders,
  ORDER_PAGE_SIZE,
  recordRefund,
  refundViaProvider,
  countFailedConfirmations,
  resendConfirmation,
  resendFailedConfirmations,
  resolveAttention,
  settleRefundByHand,
  sellAtBoxOffice,
  setOrderNote,
} from "@/modules/orders";
import { previewEmail } from "@/modules/mail";
import { defaultProvider } from "@/modules/payments";
import { KEY } from "@/seating/layout";
import { actorOf, defineRoute, IdParams, iso, LocaleSchema, LocalizedTextSchema, orNull, safeText } from "../kit";
import { limitPerStaff, type StaffEnv } from "../middleware";

// Orders for the staff (design doc 05 §5): finding, reading, cancelling, recording refunds, a note and sending the tickets again.
// Reading needs orders.view; cancelling, refunds and settling late payments orders.refund (money is involved);
// the note and sending mails orders.create. The buyer's own side is in payments.ts and tickets.ts.

const MAX_NOTE_LENGTH = 2000;
const MAX_REASON_LENGTH = 500;
const MAX_BOX_OFFICE_TICKETS = 200;
const SeatSchema = orNull(z.object({ groupKind: z.string(), groupLabel: z.string(), label: z.string() }));
const STATUSES = ORDER_STATUSES.filter((s) => s !== "cart") as [Exclude<(typeof ORDER_STATUSES)[number], "cart">, ...never[]];

const OrderRowSchema = z
  .object({
    id: z.uuid(),
    number: z.string().openapi({ example: "2027-000123" }),
    status: z.enum(ORDER_STATUSES),
    channel: z.enum(ORDER_CHANNELS),
    buyerName: z.string(),
    buyerEmail: z.string(),
    totalCents: z.number().int(),
    createdAt: z.iso.datetime(),
    eventTitle: orNull(LocalizedTextSchema).openapi({ description: "Null when the order ran out: its lines are gone." }),
    needsAttention: z.boolean().openapi({
      description:
        "Paid, but this payment could not confirm the order (it ran out, its seats went elsewhere, or another payment confirmed it): a person has to settle it.",
    }),
  })
  .openapi("OrderRow");

const OrderDetailSchema = z
  .object({
    id: z.uuid(),
    number: z.string(),
    status: z.enum(ORDER_STATUSES),
    channel: z.enum(ORDER_CHANNELS),
    locale: z.string(),
    buyer: z.object({ firstName: z.string(), lastName: z.string(), email: z.string(), phone: orNull(z.string()) }),
    totalCents: z.number().int(),
    createdAt: z.iso.datetime(),
    confirmedAt: orNull(z.iso.datetime()),
    cancelledAt: orNull(z.iso.datetime()),
    expiresAt: orNull(z.iso.datetime()).openapi({ description: "Until when an order waiting for payment holds its seats." }),
    internalNote: orNull(z.string()),
    buyerPage: orNull(z.string()).openapi({
      description:
        "The buyer's own page (tickets, PDF, paying). It holds the order's secret: do not share it beyond the buyer. Null without `orders.create`.",
    }),
    lines: z.array(
      z.object({
        id: z.uuid(),
        eventTitle: LocalizedTextSchema,
        eventSlug: z.string(),
        startsAt: z.iso.datetime(),
        ticketTypeName: LocalizedTextSchema,
        quantity: z.number().int(),
        seat: SeatSchema,
        unitPriceCents: z.number().int(),
        totalCents: z.number().int(),
      }),
    ),
    tickets: z.array(
      z.object({
        id: z.uuid(),
        status: z.enum(TICKET_STATUSES),
        ticketTypeName: LocalizedTextSchema,
        seat: SeatSchema,
        checkedInAt: orNull(z.iso.datetime()),
        priceCents: z.number().int().openapi({ description: "What the ticket cost: its share of its order line." }),
      }),
    ),
    payments: z.array(
      z.object({
        id: z.uuid(),
        provider: z.enum(PAYMENT_PROVIDERS),
        status: z.enum(PAYMENT_STATUSES),
        amountCents: z.number().int(),
        createdAt: z.iso.datetime(),
        paidAt: orNull(z.iso.datetime()),
        needsAttention: z.boolean(),
        refundedCents: z.number().int(),
        refundableCents: z.number().int().openapi({
          description:
            "What can still be recorded as paid back: what is left of it, less what the order keeps (the value of its valid tickets).",
        }),
        refunds: z.array(
          z.object({
            id: z.uuid(),
            amountCents: z.number().int(),
            status: z.enum(REFUND_STATUSES).openapi({
              description: "`pending`: the provider is still paying it back; `failed`: it did not, and the amount counts for nothing.",
            }),
            mode: z.enum(REFUND_MODES).openapi({
              description: "`api`: Lidmaat asked the provider to pay it back; `manual`: paid back elsewhere and only recorded.",
            }),
            needsAttention: z.boolean().openapi({
              description:
                "Pending, and the provider has not answered about it for an hour (the account was removed, the key changed): " +
                "its amount stays reserved until a person checks the provider's dashboard and settles it (`POST …/refunds/{refundId}/settle`).",
            }),
            reason: orNull(z.string()),
            createdAt: z.iso.datetime(),
            createdBy: orNull(z.string()).openapi({ description: "The staff member who recorded it; null once their account is gone." }),
          }),
        ),
        providerRefunds: z
          .boolean()
          .openapi({ description: "Whether this payment's provider can pay back through its own API (POST with `viaProvider`)." }),
      }),
    ),
    mails: z.array(
      z.object({
        id: z.uuid(),
        template: z.string().openapi({ example: "orderConfirmed" }),
        toEmail: z.string(),
        status: z.enum(["queued", "sent", "sent_unlogged", "failed"]),
        error: orNull(z.string()),
        createdAt: z.iso.datetime(),
        sentAt: orNull(z.iso.datetime()),
        resentFromId: orNull(z.uuid()).openapi({ description: "Sent again by a staff member: the mail it repeats." }),
        sentBy: orNull(z.string()).openapi({ description: "Who sent it again; null when Lidmaat sent it (or their account is gone)." }),
        hasPreview: z.boolean().openapi({ description: "Whether GET /orders/{id}/mails/{mailId}/preview can show it." }),
      }),
    ),
  })
  .openapi("OrderDetail");

const listRoute = defineRoute({
  perm: "orders.view",
  tag: "Orders",
  method: "get",
  path: "/orders",
  summary: "Orders",
  description:
    "Newest first, 50 per page. Baskets that were never ordered are not listed, nor orders that ran out unpaid (unless `status=expired`, or a payment came in after all).",
  query: z.object({
    q: z.string().trim().max(100).optional().openapi({ description: "Part of the number, the buyer's name or e-mail address." }),
    status: z.enum(STATUSES).optional(),
    attention: z.literal("true").optional().openapi({ description: "Only orders paid after they ran out." }),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
  }),
  ok: [
    200,
    "One page",
    z.object({ orders: z.array(OrderRowSchema), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() }),
  ],
  errors: ["invalid_request"],
});

const getRoute = defineRoute({
  perm: "orders.view",
  tag: "Orders",
  method: "get",
  path: "/orders/{id}",
  summary: "One order",
  params: IdParams,
  ok: [200, "The order with its lines, tickets and payments", OrderDetailSchema],
  errors: ["order_not_found"],
});

const CancelRefundBody = z.object({
  amountCents: z.number().int().min(1).max(MAX_PRICE_CENTS),
  reason: orNull(z.string().trim().max(MAX_REASON_LENGTH)).optional(),
  viaProvider: z.boolean().default(false).openapi({
    description:
      "Lidmaat pays the money back through the payment provider (as far as it can). Without: it was paid back elsewhere and is only recorded.",
  }),
});

const RefundBody = z.object({
  amountCents: z.number().int().min(1).max(MAX_PRICE_CENTS),
  reason: orNull(z.string().trim().max(MAX_REASON_LENGTH)).optional(),
});

const cancelRoute = defineRoute({
  perm: "orders.refund",
  tag: "Orders",
  method: "post",
  path: "/orders/{id}/cancel",
  summary: "Cancel an order or some of its tickets",
  description:
    "For an order that is confirmed or waits for payment: its tickets stop being valid, its seats are free again and the buyer gets a mail. " +
    "With `ticketIds` (a confirmed order) only those tickets; the order stays confirmed while it has valid tickets. " +
    "With `refund`, money paid back is recorded with it; with `refund.viaProvider` Lidmaat asks the payment provider to pay it back once the cancelling is done " +
    "(what the provider cannot pay back stays due on the order, see POST /orders/{id}/refunds).",
  params: IdParams,
  body: z.object({
    ticketIds: z.array(z.uuid()).min(1).max(500).optional(),
    refund: CancelRefundBody.optional(),
  }),
  bodyOptional: true,
  ok: [204, "Cancelled"],
  errors: ["invalid_request", "order_not_found", "order_not_cancellable", "ticket_not_cancellable", "refund_too_high"],
});

const PerformanceIdParams = IdParams;

const cancelImpactRoute = defineRoute({
  perm: "events.manage",
  tag: "Orders",
  method: "get",
  path: "/performances/{id}/cancel-impact",
  summary: "What cancelling a performance would touch",
  description: "The orders and tickets that cancelling the performance cancels, and roughly the money that goes back.",
  params: PerformanceIdParams,
  ok: [
    200,
    "The impact",
    z
      .object({
        orders: z.int(),
        tickets: z.int(),
        paidCents: z.int().openapi({ description: "What the tickets of confirmed orders cost: roughly what goes back." }),
        canRefundViaProvider: z
          .boolean()
          .openapi({ description: "Some of that money was paid with a provider that Lidmaat can pay back through." }),
      })
      .openapi("PerformanceCancelImpact"),
  ],
  errors: ["performance_not_found"],
});

const cancelPerformanceRoute = defineRoute({
  perm: "events.manage",
  tag: "Orders",
  method: "post",
  path: "/performances/{id}/cancel",
  summary: "Cancel a performance and its orders",
  description:
    "Sets the performance to `cancelled` and cancels every order's valid tickets for it (the whole order when it has no others); each buyer gets a mail. " +
    "With `refund` the paid money goes back through the payment provider as far as it can (also needs the permission `orders.refund`); the rest stays due on the order. " +
    "One order failing does not stop the others: `failed` says how many were left as they were.",
  params: PerformanceIdParams,
  body: z.object({ refund: z.boolean().default(false) }).openapi("CancelPerformance"),
  bodyOptional: true,
  ok: [
    200,
    "Cancelled",
    z
      .object({
        orders: z.int().openapi({ description: "Orders cancelled, wholly or for their tickets of this performance." }),
        refundedCents: z.int(),
        pendingCents: z.int().openapi({ description: "The provider is still paying this back." }),
        dueCents: z.int().openapi({ description: "Still to be paid back by a person." }),
        failed: z.int(),
      })
      .openapi("CancelPerformanceResult"),
  ],
  errors: ["performance_not_found", "missing_permission"],
});

const refundRoute = defineRoute({
  perm: "orders.refund",
  tag: "Orders",
  method: "post",
  path: "/orders/{id}/refunds",
  summary: "Record a refund",
  description:
    "Records that money of a paid payment went back to the buyer. With `viaProvider` (and a provider that can refund, see " +
    "`providerRefunds` on the order's payments) Lidmaat asks the provider's API to pay back and records it in the same step: " +
    "the amount is reserved first, so two requests at once never pay the same money back twice; " +
    "otherwise the money was paid back outside Lidmaat (the provider's portal, a bank transfer) and only recorded here. " +
    "A confirmed order keeps the value of its valid tickets: cancel tickets first to pay them back.",
  params: IdParams,
  body: RefundBody.extend({ paymentId: z.uuid(), viaProvider: z.boolean().default(false) }),
  ok: [
    201,
    "Recorded",
    z.object({
      id: z.uuid(),
      status: z.enum(["done", "pending"]).openapi({
        description:
          "`done`: the money went back. `pending` (only with `viaProvider`): the provider is still busy or did not answer in time; " +
          "the amount stays reserved and Lidmaat checks with the provider every minute until it is `done` or `failed`.",
      }),
    }),
  ],
  errors: ["invalid_request", "order_not_found", "payment_not_found", "refund_too_high", "payment_provider_error"],
});

const sellRoute = defineRoute({
  perm: "orders.create",
  tag: "Orders",
  method: "post",
  path: "/box-office/orders",
  summary: "Sell at the box office",
  description:
    "Makes an order in one step: seats (each with a ticket type) or a number of free places, the buyer and how they pay. " +
    "Staff may sell blocked seats and box-office-only ticket types, also outside the sale period. `cash` (or nothing to pay) is " +
    "confirmed at once; `online` waits for the buyer to pay online on the order page (`orderPage`), with the connected provider. " +
    "Without an e-mail address no mail is sent. A choice that leaves a single seat answers `single_seat` until `allowSingles` is true.",
  body: z.object({
    performanceId: z.uuid(),
    seats: z
      .array(z.object({ seatKey: z.string().regex(KEY), ticketTypeId: z.uuid() }))
      .max(MAX_BOX_OFFICE_TICKETS)
      .default([]),
    places: z
      .array(z.object({ ticketTypeId: z.uuid(), quantity: z.number().int().min(0).max(MAX_BOX_OFFICE_TICKETS) }))
      .max(20)
      .default([]),
    buyer: z.object({
      firstName: safeText(80).default(""),
      lastName: safeText(80).default(""),
      email: orNull(z.string().trim().pipe(z.email().max(254))).default(null),
      phone: orNull(safeText(30).min(1)).default(null),
    }),
    locale: LocaleSchema,
    payment: z.enum(BOX_OFFICE_PAYMENTS),
    allowSingles: z.boolean().default(false),
  }),
  ok: [
    201,
    "Sold (or waiting for payment)",
    z.object({
      id: z.uuid(),
      number: z.string(),
      status: z.enum(["pending_payment", "confirmed"]),
      totalCents: z.number().int(),
      orderPage: z.string().openapi({ description: "The buyer's page: the tickets, and where they pay online while the order waits." }),
    }),
  ],
  errors: [
    "invalid_request",
    "performance_not_found",
    "performance_not_on_sale",
    "no_seats_chosen",
    "seat_not_found",
    "seat_taken",
    "single_seat",
    "places_not_for_sale",
    "places_not_available",
    "ticket_type_not_available",
    "ticket_type_limit",
    "payments_unavailable",
  ],
});

const noteRoute = defineRoute({
  perm: "orders.create",
  tag: "Orders",
  method: "put",
  path: "/orders/{id}/note",
  summary: "Set the internal note",
  description: "Only staff see it. An empty note removes it.",
  params: IdParams,
  body: z.object({ note: orNull(z.string().max(MAX_NOTE_LENGTH)) }),
  ok: [204, "Saved"],
  errors: ["invalid_request", "order_not_found"],
});

const attentionRoute = defineRoute({
  perm: "orders.refund",
  tag: "Orders",
  method: "post",
  path: "/orders/{id}/resolve-attention",
  summary: "Mark a late payment as settled",
  description: "A payment that came in after the order ran out stops being flagged once a person has settled it with the buyer.",
  params: IdParams,
  ok: [204, "Settled (or nothing was flagged)"],
  errors: ["order_not_found"],
});

const settleRefundRoute = defineRoute({
  perm: "orders.refund",
  tag: "Orders",
  method: "post",
  path: "/orders/{id}/refunds/{refundId}/settle",
  summary: "Settle a refund the provider cannot be asked about",
  description:
    "For a refund through the provider that is still pending and that the provider has not answered about for a while " +
    "(`needsAttention`): a person looked in the provider's own dashboard. `done`: the money went back there; `failed`: it " +
    "did not, and the amount can be paid back again. Any other refund is left to the provider (`refund_not_stuck`).",
  params: IdParams.extend({ refundId: z.uuid().openapi({ param: { name: "refundId", in: "path" } }) }),
  body: z.object({ outcome: z.enum(["done", "failed"]) }),
  ok: [204, "Settled"],
  errors: ["invalid_request", "order_not_found", "refund_not_found", "refund_not_stuck"],
});

const previewRoute = defineRoute({
  perm: "orders.view",
  tag: "Orders",
  method: "get",
  path: "/orders/{id}/mails/{mailId}/preview",
  summary: "What a mail about the order looked like",
  description: "Rendered again from what was kept, without its secrets: a link that needed one (the order page) points nowhere.",
  params: IdParams.extend({ mailId: z.uuid().openapi({ param: { name: "mailId", in: "path" } }) }),
  ok: [200, "The mail", z.object({ subject: z.string(), html: z.string() })],
  errors: ["mail_not_found"],
});

const resendRoute = defineRoute({
  perm: "orders.create",
  tag: "Orders",
  method: "post",
  path: "/orders/{id}/resend",
  summary: "Send the tickets again",
  description: "Queues the confirmation mail with the tickets again, to the buyer or to the address in `to`.",
  limit: limitPerStaff("resendOrderMail"),
  params: IdParams,
  body: z.object({ to: z.string().trim().pipe(z.email().max(254)).optional() }),
  ok: [202, "Queued", z.object({ id: z.uuid().openapi({ description: "The row of the mail log." }) })],
  errors: ["invalid_request", "order_not_found", "order_not_confirmed", "mail_unavailable", "too_many_requests"],
});

const failedMailsRoute = defineRoute({
  perm: "orders.create",
  tag: "Orders",
  method: "get",
  path: "/order-mails/failed",
  summary: "Count the confirmations that failed",
  description:
    "Confirmed orders of the last 14 days whose last confirmation mail failed (the queue gave up): the buyer has no " +
    "tickets. Counts up to 201; more than 200 means one resend does not reach them all.",
  ok: [200, "The count", z.object({ count: z.number().int() })],
});

const resendFailedRoute = defineRoute({
  perm: "orders.create",
  tag: "Orders",
  method: "post",
  path: "/order-mails/failed/resend",
  summary: "Send every failed confirmation again",
  description:
    "Queues the confirmation again for each order that GET /order-mails/failed counts (200 at most per call), to the " +
    "buyer's address, as POST /orders/{id}/resend does for one. An order that changed meanwhile is skipped.",
  limit: limitPerStaff("resendOrderMail"),
  ok: [202, "Queued", z.object({ resent: z.number().int(), skipped: z.number().int() })],
});

export const ordersRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(failedMailsRoute, async (c) => c.json({ count: await countFailedConfirmations() }, 200))
  .openapi(resendFailedRoute, async (c) => c.json(await resendFailedConfirmations(actorOf(c)), 202))
  .openapi(listRoute, async (c) => {
    const q = c.req.valid("query");
    const { orders, total } = await listOrders({ q: q.q, status: q.status, attention: q.attention === "true" }, q.page);
    return c.json(
      { orders: orders.map((o) => ({ ...o, createdAt: iso(o.createdAt) })), total, page: q.page, pageSize: ORDER_PAGE_SIZE },
      200,
    );
  })
  .openapi(getRoute, async (c) => {
    const found = await getOrderDetail(c.req.valid("param").id, { withBuyerPage: can(c.get("staff").role, "orders.create") });
    if (!found) throw new DomainError("order_not_found");
    return c.json(
      {
        ...found,
        createdAt: iso(found.createdAt),
        confirmedAt: found.confirmedAt ? iso(found.confirmedAt) : null,
        cancelledAt: found.cancelledAt ? iso(found.cancelledAt) : null,
        expiresAt: found.expiresAt ? iso(found.expiresAt) : null,
        lines: found.lines.map((l) => ({ ...l, startsAt: iso(l.startsAt) })),
        tickets: found.tickets.map((t) => ({ ...t, checkedInAt: t.checkedInAt ? iso(t.checkedInAt) : null })),
        payments: found.payments.map((p) => ({
          ...p,
          createdAt: iso(p.createdAt),
          paidAt: p.paidAt ? iso(p.paidAt) : null,
          refunds: p.refunds.map((r) => ({ ...r, createdAt: iso(r.createdAt) })),
        })),
        mails: found.mails.map((m) => ({ ...m, createdAt: iso(m.createdAt), sentAt: m.sentAt ? iso(m.sentAt) : null })),
      },
      200,
    );
  })
  .openapi(cancelRoute, async (c) => {
    await cancelOrder(c.req.valid("param").id, c.req.valid("json") ?? {}, actorOf(c));
    return c.body(null, 204);
  })
  .openapi(cancelImpactRoute, async (c) => c.json(await cancelImpact(c.req.valid("param").id), 200))
  .openapi(cancelPerformanceRoute, async (c) => {
    const refund = c.req.valid("json")?.refund ?? false;
    // Paying money back is a permission of its own (orders.refund): not something events.manage alone can do.
    if (refund && !can(c.get("staff").role, "orders.refund")) throw new DomainError("missing_permission");
    return c.json(await cancelPerformance(c.req.valid("param").id, { refund }, actorOf(c)), 200);
  })
  .openapi(refundRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const result = body.viaProvider
      ? await refundViaProvider(id, body, actorOf(c))
      : { id: await recordRefund(id, body, actorOf(c)), status: "done" as const };
    return c.json(result, 201);
  })
  .openapi(sellRoute, async (c) => {
    const body = c.req.valid("json");
    // A name is only needed when there is somebody to write to or to pay later: cash at the door can do without.
    const named = body.buyer.firstName.trim() !== "" && body.buyer.lastName.trim() !== "";
    if (!named && (body.payment === "online" || body.buyer.email)) {
      const missing = [body.buyer.firstName.trim() ? null : "buyer.firstName", body.buyer.lastName.trim() ? null : "buyer.lastName"];
      throw new DomainError(
        "invalid_request",
        missing.filter((path): path is string => !!path).map((path) => ({ path, message: "required" })),
      );
    }
    if (!named) body.buyer = { ...body.buyer, firstName: ANONYMOUS_BUYER.firstName, lastName: ANONYMOUS_BUYER.lastName };
    // Paying online needs a provider; better to hear it now than when the buyer stands at the desk.
    if (body.payment === "online" && !(await defaultProvider())) throw new DomainError("payments_unavailable");
    const sold = await sellAtBoxOffice(body, actorOf(c));
    return c.json(
      { id: sold.id, number: sold.number, status: sold.status, totalCents: sold.totalCents, orderPage: ROUTES.order(sold.token) },
      201,
    );
  })
  .openapi(noteRoute, async (c) => {
    await setOrderNote(c.req.valid("param").id, c.req.valid("json").note, actorOf(c));
    return c.body(null, 204);
  })
  .openapi(attentionRoute, async (c) => {
    await resolveAttention(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  })
  .openapi(settleRefundRoute, async (c) => {
    const { id, refundId } = c.req.valid("param");
    await settleRefundByHand(id, refundId, c.req.valid("json").outcome, actorOf(c));
    return c.body(null, 204);
  })
  .openapi(previewRoute, async (c) => {
    const { id, mailId } = c.req.valid("param");
    const mail = await previewEmail(mailId, id);
    if (!mail) throw new DomainError("mail_not_found");
    return c.json(mail, 200);
  })
  .openapi(resendRoute, async (c) =>
    c.json({ id: await resendConfirmation(c.req.valid("param").id, actorOf(c), c.req.valid("json").to) }, 202),
  );
