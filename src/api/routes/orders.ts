import { OpenAPIHono, z } from "@hono/zod-openapi";
import { ROUTES } from "@/core/constants";
import { DomainError } from "@/core/errors";
import { MAX_FLEX_DATES } from "@/core/events";
import { can } from "@/core/security/permissions";
import { MAX_PRICE_CENTS } from "@/core/money";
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
  renameTicket,
  countBuyers,
  countFailedConfirmations,
  resendConfirmation,
  resendFailedConfirmations,
  resolveAttention,
  settleRefundByHand,
  quoteBoxOffice,
  sellAtBoxOffice,
  sellSubscription,
  type BoxOfficeInput,
  type BoxOfficeOrder,
  setOrderNote,
} from "@/modules/orders";
import { previewEmail } from "@/modules/mail";
import { defaultProvider } from "@/modules/payments";
import { KEY } from "@/seating/layout";
import { actorOf, AttendeeNameSchema, defineRoute, IdParams, iso, LocaleSchema, orNull, safeText, TypedCodeSchema } from "../kit";
import { limitPerStaff, type StaffEnv } from "../middleware";
import { PLACED_STATUSES } from "@/core/orders";
import { ExtraChoicesSchema, OrderRowSchema, OrderDetailSchema, OrderPriceSchema, priceView } from "./order-schemas";

// Orders for the staff (design doc 05 §5): finding, reading, cancelling, recording refunds, a note and sending the tickets again.
// Reading needs orders.view; cancelling, refunds and settling late payments orders.refund (money is involved);
// the note and sending mails orders.create. The buyer's own side is in payments.ts and tickets.ts.

const MAX_NOTE_LENGTH = 2000;
const MAX_REASON_LENGTH = 500;
const MAX_BOX_OFFICE_TICKETS = 200;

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
    status: z.enum(PLACED_STATUSES).optional(),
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
    "With `ticketIds` and/or `extraItemIds` (a confirmed order) only those; the order stays confirmed while something of it is valid. A family ticket goes as a whole. " +
    "With `refund`, money paid back is recorded with it; with `refund.viaProvider` Lidmaat asks the payment provider to pay it back once the cancelling is done " +
    "(what the provider cannot pay back stays due on the order, see POST /orders/{id}/refunds).",
  params: IdParams,
  body: z
    .object({
      ticketIds: z.array(z.uuid()).max(500).optional(),
      extraItemIds: z.array(z.uuid()).max(500).optional(),
      refund: CancelRefundBody.optional(),
    })
    .refine((b) => (!b.ticketIds && !b.extraItemIds) || !!b.ticketIds?.length || !!b.extraItemIds?.length, "Nothing is chosen"),
  bodyOptional: true,
  ok: [204, "Cancelled"],
  errors: [
    "invalid_request",
    "order_not_found",
    "order_not_cancellable",
    "ticket_not_cancellable",
    "family_ticket_whole",
    "refund_too_high",
  ],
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
        passes: z.int().openapi({ description: "Passes that stay valid, for their other dates. Not in the numbers above." }),
      })
      .openapi("PerformanceCancelImpact"),
  ],
  errors: ["performance_not_found"],
});

const buyersRoute = defineRoute({
  perm: "events.manage",
  tag: "Orders",
  method: "get",
  path: "/performances/{id}/buyers",
  summary: "Count the buyers of a performance",
  description: "How many orders `tellBuyers` of PATCH /performances/{id} mails.",
  params: PerformanceIdParams,
  ok: [
    200,
    "The count",
    z
      .object({
        orders: z.int().openapi({ description: "Confirmed orders with a valid ticket for it and an e-mail address." }),
        withoutEmail: z.int().openapi({ description: "Such orders without an address (sold at the box office): they get no mail." }),
      })
      .openapi("PerformanceBuyers"),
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
    "Sets the performance to `cancelled` and cancels every order's valid tickets for it (the whole order when it has no others); a pass stays valid while another of its dates goes on. Each buyer gets a mail. " +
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
  body: RefundBody.extend({
    paymentId: z.uuid(),
    viaProvider: z.boolean().default(false),
    requestId: z.string().min(16).max(100).optional().openapi({
      description: "Random, new for every refund. Send the same one again when no answer came: the refund is made once.",
    }),
  }),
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

const boxOfficeSeats = z
  .array(z.object({ seatKey: z.string().regex(KEY), ticketTypeId: z.uuid(), attendeeName: AttendeeNameSchema.optional() }))
  .max(MAX_BOX_OFFICE_TICKETS);

const boxOfficeFlexPasses = z
  .array(
    z.object({
      ticketTypeId: z.uuid(),
      performanceIds: z.array(z.uuid()).max(MAX_FLEX_DATES),
      attendeeName: AttendeeNameSchema.optional(),
    }),
  )
  .max(20)
  .default([])
  .openapi({ description: "Flex passes, each with its chosen dates of the event (as many as the ticket type's `flexDates`)." });

/** Who buys at the desk and how they pay. */
const boxOfficeBuyer = {
  buyer: z.object({
    firstName: safeText(80).default(""),
    lastName: safeText(80).default(""),
    email: orNull(z.string().trim().pipe(z.email().max(254))).default(null),
    phone: orNull(safeText(30).min(1)).default(null),
  }),
  locale: LocaleSchema,
  payment: z.enum(BOX_OFFICE_PAYMENTS),
  requestId: z.string().min(16).max(100).optional().openapi({
    description: "Random, new for every sale. Send the same one again when no answer came: the sale is made once.",
  }),
  discountCode: TypedCodeSchema.default(null),
  expectedTotalCents: z.number().int().min(0).optional().openapi({
    description: "The total on the screen at the desk. When it is another one now, nothing is sold: `price_changed`.",
  }),
};

const boxOfficePriceRoute = defineRoute({
  perm: "orders.create",
  tag: "Orders",
  method: "post",
  path: "/box-office/price",
  summary: "What a sale at the box office costs",
  description: "The total with its discounts, before selling. Of a performance or a subscription. Changes nothing.",
  body: z
    .object({
      performanceId: z.uuid().optional(),
      subscriptionId: z.uuid().optional(),
      seats: boxOfficeSeats.default([]),
      places: z
        .array(z.object({ ticketTypeId: z.uuid(), quantity: z.number().int().min(0).max(MAX_BOX_OFFICE_TICKETS) }))
        .max(20)
        .default([]),
      flexPasses: boxOfficeFlexPasses,
      extras: ExtraChoicesSchema,
      discountCode: TypedCodeSchema.default(null),
    })
    .refine((b) => !b.performanceId !== !b.subscriptionId, "Give `performanceId` or `subscriptionId`"),
  ok: [200, "The price", OrderPriceSchema],
  errors: [
    "invalid_request",
    "performance_not_found",
    "subscription_not_on_sale",
    "ticket_type_not_available",
    "flex_choice_invalid",
    "family_ticket_incomplete",
    "extra_not_available",
  ],
});

const SoldSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  status: z.enum(["pending_payment", "confirmed"]),
  totalCents: z.number().int(),
  orderPage: z.string().openapi({ description: "The buyer's page: the tickets, and where they pay online while the order waits." }),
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
    seats: boxOfficeSeats.default([]),
    places: z
      .array(
        z.object({
          ticketTypeId: z.uuid(),
          quantity: z.number().int().min(0).max(MAX_BOX_OFFICE_TICKETS),
          attendeeNames: z.array(AttendeeNameSchema).max(MAX_BOX_OFFICE_TICKETS).optional().openapi({
            description:
              "A name per ticket (for a family ticket one per person), for ticket types that ask for it. Empty or left out: in the buyer's name.",
          }),
        }),
      )
      .max(20)
      .default([]),
    flexPasses: boxOfficeFlexPasses,
    extras: ExtraChoicesSchema,
    ...boxOfficeBuyer,
    allowSingles: z.boolean().default(false),
  }),
  ok: [201, "Sold (or waiting for payment)", SoldSchema],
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
    "flex_choice_invalid",
    "ticket_type_limit",
    "family_ticket_incomplete",
    "extra_not_available",
    "price_changed",
    "discount_code_rejected",
    "payments_unavailable",
    "order_not_payable",
    "amount_too_low",
  ],
});

const sellSubscriptionRoute = defineRoute({
  perm: "orders.create",
  tag: "Orders",
  method: "post",
  path: "/box-office/subscriptions",
  summary: "Sell a subscription at the box office",
  description:
    "Like `POST /box-office/orders`: every seat is sold on all dates of the subscription. Staff may sell blocked seats and " +
    "box-office-only rates, also outside the sales period, until the first date starts.",
  body: z.object({ subscriptionId: z.uuid(), seats: boxOfficeSeats.min(1), ...boxOfficeBuyer }),
  ok: [201, "Sold (or waiting for payment)", SoldSchema],
  errors: [
    "invalid_request",
    "subscription_not_found",
    "subscription_not_on_sale",
    "seat_not_found",
    "seat_taken",
    "ticket_type_not_available",
    "price_changed",
    "discount_code_rejected",
    "payments_unavailable",
    "order_not_payable",
    "amount_too_low",
  ],
});

/** Checks who a sale at the desk is for, and that it can be paid. */
async function checkBoxOfficeBuyer(body: Pick<BoxOfficeInput, "buyer" | "payment">): Promise<void> {
  // A name is only needed when there is somebody to write to or to pay later: cash at the door can do without.
  const named = body.buyer.firstName.trim() !== "" && body.buyer.lastName.trim() !== "";
  if (!named && (body.payment === "online" || body.buyer.email)) {
    const missing = [body.buyer.firstName.trim() ? null : "buyer.firstName", body.buyer.lastName.trim() ? null : "buyer.lastName"];
    throw new DomainError(
      "invalid_request",
      missing.filter((path): path is string => !!path).map((path) => ({ path, message: "required" })),
    );
  }
  if (!named) body.buyer = { ...body.buyer, ...ANONYMOUS_BUYER };
  // Paying online needs a provider; better to hear it now than when the buyer stands at the desk.
  if (body.payment === "online" && !(await defaultProvider())) throw new DomainError("payments_unavailable");
}

const soldView = (sold: BoxOfficeOrder) => ({
  id: sold.id,
  number: sold.number,
  status: sold.status,
  totalCents: sold.totalCents,
  orderPage: ROUTES.order(sold.token),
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

const renameRoute = defineRoute({
  perm: "orders.create",
  tag: "Orders",
  method: "put",
  path: "/tickets/{id}/name",
  summary: "Change the name on a ticket",
  description: "Any valid ticket. Its QR code stays the same.",
  params: IdParams,
  body: z.object({ name: AttendeeNameSchema.min(1) }),
  ok: [204, "Changed"],
  errors: ["invalid_request", "ticket_not_renameable"],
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

export const boxOfficeRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(boxOfficePriceRoute, async (c) => c.json(priceView(await quoteBoxOffice(c.req.valid("json"))), 200))
  .openapi(sellRoute, async (c) => {
    const body = c.req.valid("json");
    await checkBoxOfficeBuyer(body);
    return c.json(soldView(await sellAtBoxOffice(body, actorOf(c))), 201);
  })
  .openapi(sellSubscriptionRoute, async (c) => {
    const body = c.req.valid("json");
    await checkBoxOfficeBuyer(body);
    return c.json(soldView(await sellSubscription(body, actorOf(c))), 201);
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
        lines: found.lines.map((l) => ({
          ...l,
          startsAt: iso(l.startsAt),
          passDates: l.passDates && l.passDates.map((d) => ({ ...d, startsAt: iso(d.startsAt) })),
        })),
        tickets: found.tickets.map((t) => ({ ...t, startsAt: iso(t.startsAt), checkedInAt: t.checkedInAt ? iso(t.checkedInAt) : null })),
        extras: found.extras.map((e) => ({ ...e, items: e.items.map((i) => ({ ...i, handedOutAt: iso(i.handedOutAt) })) })),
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
  .openapi(buyersRoute, async (c) => c.json(await countBuyers(c.req.valid("param").id), 200))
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
  .openapi(noteRoute, async (c) => {
    await setOrderNote(c.req.valid("param").id, c.req.valid("json").note, actorOf(c));
    return c.body(null, 204);
  })
  .openapi(renameRoute, async (c) => {
    await renameTicket(c.req.valid("param").id, c.req.valid("json").name, actorOf(c));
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
