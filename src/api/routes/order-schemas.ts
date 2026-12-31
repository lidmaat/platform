import { z } from "@hono/zod-openapi";
import { ORDER_CHANNELS, ORDER_STATUSES, TICKET_STATUSES } from "@/core/orders";
import { PAYMENT_PROVIDERS, PAYMENT_STATUSES, REFUND_MODES, REFUND_STATUSES } from "@/core/payments";
import { type OrderPrice } from "@/modules/orders";
import { GivenDiscountsSchema, LocalizedTextSchema, orNull, PassDatesSchema } from "../kit";

export const SeatSchema = orNull(z.object({ groupKind: z.string(), groupLabel: z.string(), label: z.string() }));

/** A card for a number of visits. */
export const VisitsSchema = z.object({ total: z.number().int(), used: z.number().int() });

/** The extras someone buys next to their tickets. */
export const ExtraChoicesSchema = z
  .array(z.object({ extraId: z.uuid(), quantity: z.number().int().min(0).max(100) }))
  .max(50)
  .default([])
  .openapi({ description: "Extras of the event, next to the tickets. Not with a subscription." });

/** What tickets cost before they are ordered or sold. */
export const OrderPriceSchema = z
  .object({
    subtotalCents: z.number().int(),
    discounts: GivenDiscountsSchema,
    totalCents: z.number().int(),
    code: orNull(z.string()).openapi({
      description:
        "What became of the code: `applied`, `not_better` (other discounts take off as much or more), or why it does not count: " +
        "`not_found`, `not_yet`, `over`, `used_up`, `other_tickets`, `min_tickets:N`, `min_dates:N`. Null without a code.",
    }),
  })
  .openapi("OrderPrice");

export const priceView = (p: OrderPrice): z.infer<typeof OrderPriceSchema> => ({
  subtotalCents: p.subtotalCents,
  discounts: p.discounts.map(({ name, code, amountCents }) => ({ name, code, amountCents })),
  totalCents: p.totalCents,
  code: p.code,
});

export const OrderRowSchema = z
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

export const OrderDetailSchema = z
  .object({
    id: z.uuid(),
    number: z.string(),
    status: z.enum(ORDER_STATUSES),
    channel: z.enum(ORDER_CHANNELS),
    locale: z.string(),
    buyer: z.object({ firstName: z.string(), lastName: z.string(), email: z.string(), phone: orNull(z.string()) }),
    discounts: GivenDiscountsSchema,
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
    extras: z
      .array(
        z.object({
          id: z.uuid(),
          name: LocalizedTextSchema,
          quantity: z.number().int(),
          unitPriceCents: z.number().int(),
          totalCents: z.number().int(),
          items: z.array(z.object({ id: z.uuid(), status: z.enum(TICKET_STATUSES), handedOutAt: orNull(z.iso.datetime()) })),
        }),
      )
      .openapi({ description: "Bought next to the tickets; `items` holds each one, once the order is confirmed." }),
    lines: z.array(
      z.object({
        id: z.uuid(),
        eventTitle: LocalizedTextSchema,
        eventSlug: z.string(),
        startsAt: z.iso.datetime(),
        passDates: PassDatesSchema,
        ticketTypeName: LocalizedTextSchema,
        quantity: z.number().int().openapi({ description: "Tickets; a family ticket for places without a seat is one." }),
        persons: z.number().int().openapi({ description: "How many people one ticket of this type is for." }),
        seat: SeatSchema,
        unitPriceCents: z.number().int(),
        discountCents: z.number().int().openapi({ description: "Its part of `discounts`; already off `totalCents`." }),
        totalCents: z.number().int(),
      }),
    ),
    tickets: z.array(
      z.object({
        id: z.uuid(),
        status: z.enum(TICKET_STATUSES),
        ticketTypeName: LocalizedTextSchema,
        attendeeName: orNull(z.string()).openapi({ description: "Whose ticket it is; null = in the buyer's name." }),
        asksName: z.boolean().openapi({ description: "The ticket type asks for a name per ticket." }),
        seat: SeatSchema,
        checkedInAt: orNull(z.iso.datetime()),
        priceCents: z.number().int().openapi({ description: "What the ticket cost: its share of its order line." }),
        familyId: orNull(z.uuid()).openapi({
          description: "The tickets of one family ticket, or of one flex pass (one per date), share it: they are only cancelled together.",
        }),
        startsAt: z.iso.datetime().openapi({ description: "The date it is for." }),
        visits: orNull(VisitsSchema),
      }),
    ),
    refundableCents: z.number().int().openapi({
      description: "What can still go back over all payments together: less than their sum when an order was paid twice.",
    }),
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
