import { OpenAPIHono, z } from "@hono/zod-openapi";
import { deleteCookie, getCookie } from "hono/cookie";
import { DomainError } from "@/core/errors";
import { CART_COOKIE } from "@/core/orders";
import { normalizeEmail, SLUG } from "@/core/text";
import { findPublicPerformanceId } from "@/modules/events";
import { checkout, type CheckoutInput, quoteCheckout, TOKEN_PATTERN } from "@/modules/orders";
import { KEY } from "@/seating/layout";
import type { Context } from "hono";
import { AttendeeNameSchema, defineRoute, LocaleSchema, safeText, TypedCodeSchema } from "../kit";
import { countPerIp, PUBLIC_LIMITS, limitPerIp } from "../middleware";
import { ExtraChoicesSchema, OrderPriceSchema, priceView } from "./order-schemas";

// Checking out (design doc 05 §3): the basket of this browser becomes an order. The basket's secret is
// in the cookie; the answer gives it back as the order's secret (`/t/<token>`), because the page
// cannot read the cookie, and the basket cookie is then over.

const MAX_NAME_LENGTH = 80;
const MAX_CHOICES = 50;

const BuyerSchema = z
  .object({
    firstName: safeText(MAX_NAME_LENGTH).min(1).openapi({ example: "Jan" }),
    lastName: safeText(MAX_NAME_LENGTH).min(1).openapi({ example: "Peeters" }),
    email: z.string().trim().pipe(z.email().max(254)).openapi({ example: "jan@example.com" }),
    phone: safeText(30).min(1).nullable().optional().openapi({ example: "0470 12 34 56" }),
  })
  .openapi("Buyer");

/** What the buyer picks per seat, and the discount code. */
const tickets = {
  choices: z
    .array(
      z.object({
        eventSlug: z.string().regex(SLUG),
        performanceSlug: z.string().regex(/^\d{4}-\d{2}-\d{2}-\d{4}$/),
        seatKey: z.string().regex(KEY),
        ticketTypeId: z.uuid(),
        attendeeName: AttendeeNameSchema.optional(),
      }),
    )
    .max(MAX_CHOICES)
    .default([])
    .openapi({ description: "The ticket type per seat; a seat that is not named keeps the one it has." }),
  subscriptionSeats: z
    .array(z.object({ seatKey: z.string().regex(KEY), ticketTypeId: z.uuid(), attendeeName: AttendeeNameSchema.optional() }))
    .max(MAX_CHOICES)
    .default([])
    .openapi({ description: "For a basket with a subscription, instead of `choices`: the rate (and name) per seat, for all its dates." }),
  extras: ExtraChoicesSchema,
  discountCode: TypedCodeSchema.default(null),
};

const PriceBody = z.object(tickets).openapi("CheckoutPriceBody");

const CheckoutBody = z
  .object({
    buyer: BuyerSchema,
    locale: LocaleSchema.openapi({ description: "The language of the buyer's pages and mails." }),
    termsAccepted: z.literal(true).openapi({ description: "The buyer agreed to the terms. Must be `true`." }),
    ...tickets,
    placeNames: z
      .array(
        z.object({
          eventSlug: z.string().regex(SLUG),
          performanceSlug: z.string().regex(/^\d{4}-\d{2}-\d{2}-\d{4}$/),
          ticketTypeId: z.uuid(),
          names: z.array(AttendeeNameSchema).max(MAX_CHOICES),
        }),
      )
      .max(MAX_CHOICES)
      .default([])
      .openapi({
        description:
          "For places without a seat: a name per ticket (for a family ticket one per person). Needed (here, or `attendeeName` for a seat) for ticket types with " +
          "`requiresAttendeeName`, else `attendee_names_required`; names for other ticket types are not kept.",
      }),
    flexNames: z
      .array(z.object({ id: z.uuid(), name: AttendeeNameSchema }))
      .max(MAX_CHOICES)
      .default([])
      .openapi({ description: "For flex passes that need a name: one name per pass (`flexPasses[].id` of the basket)." }),
    expectedTotalCents: z.number().int().min(0).optional().openapi({
      description: "The total the buyer saw. When today's prices add up to another total, the order is not placed: `price_changed`.",
    }),
  })
  .openapi("CheckoutBody");

const PlacedOrderSchema = z
  .object({
    token: z.string().openapi({ description: "The order's secret: `/t/<token>`." }),
    number: z.string().openapi({ example: "2026-000123" }),
    status: z.enum(["pending_payment", "confirmed"]).openapi({ description: "`confirmed` when there was nothing to pay." }),
    totalCents: z.number().int(),
  })
  .openapi("PlacedOrder");

const checkoutRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("checkout", PUBLIC_LIMITS.checkout),
  tag: "Cart",
  method: "post",
  path: "/checkout",
  summary: "Place the order",
  description:
    "Turns the basket (cookie) into an order: the buyer's ticket type per seat, today's prices, the buyer's details and an order number. " +
    "Something to pay: `pending_payment`, the seats stay held until the basket's time is over. Nothing to pay: `confirmed` at once, with tickets. " +
    "The basket's timer keeps running. All or nothing.",
  body: CheckoutBody,
  ok: [200, "The order", PlacedOrderSchema],
  errors: [
    "invalid_request",
    "cart_not_found",
    "cart_empty",
    "performance_not_found",
    "performance_not_on_sale",
    "subscription_not_found",
    "subscription_not_on_sale",
    "seat_not_found",
    "ticket_type_not_available",
    "ticket_type_limit",
    "family_ticket_incomplete",
    "extra_not_available",
    "price_changed",
    "discount_code_rejected",
    "amount_too_low",
    "attendee_names_required",
  ],
});

const priceRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("checkout-price", PUBLIC_LIMITS.cartRead),
  tag: "Cart",
  method: "post",
  path: "/checkout/price",
  summary: "What the basket costs",
  description:
    "The total with these ticket types and this discount code, before ordering. Changes nothing, and does not keep a discount " +
    "with a maximum number of uses for the buyer: that happens when the order is placed.",
  body: PriceBody,
  ok: [200, "The price", OrderPriceSchema],
  errors: [
    "invalid_request",
    "cart_not_found",
    "cart_empty",
    "performance_not_found",
    "ticket_type_not_available",
    "family_ticket_incomplete",
    "extra_not_available",
  ],
});

const wrongCodes = countPerIp("wrong-discount-code", PUBLIC_LIMITS.wrongDiscountCode);

/** Runs `price` for what was typed: a code that does not exist counts as a guess, and after too many none is looked up. */
async function countingGuesses<T>(
  c: Context,
  code: string | null,
  price: () => Promise<T>,
  unknown: (result: T) => boolean = () => false,
): Promise<T> {
  if (!code) return price();
  wrongCodes.refuseWhenOver(c.req.raw.headers);
  try {
    const result = await price();
    if (unknown(result)) wrongCodes.count(c.req.raw.headers);
    return result;
  } catch (err) {
    if (err instanceof DomainError && err.code === "discount_code_rejected" && err.problems[0]?.message === "not_found")
      wrongCodes.count(c.req.raw.headers);
    throw err;
  }
}

/** Finds the performances of a body by their address, each once. */
function performanceIds() {
  const ids = new Map<string, string>();
  return async (at: { eventSlug: string; performanceSlug: string }) => {
    const key = `${at.eventSlug}/${at.performanceSlug}`;
    const performanceId = ids.get(key) ?? (await findPublicPerformanceId(at.eventSlug, at.performanceSlug));
    if (!performanceId) throw new DomainError("performance_not_found");
    ids.set(key, performanceId);
    return performanceId;
  };
}

async function choicesOf(given: z.infer<typeof PriceBody>["choices"], performanceIdOf: ReturnType<typeof performanceIds>) {
  const choices: CheckoutInput["choices"][number][] = [];
  for (const { seatKey, ticketTypeId, attendeeName, ...at } of given)
    choices.push({ performanceId: await performanceIdOf(at), seatKey, ticketTypeId, attendeeName });
  return choices;
}

function cartToken(c: Context): string {
  const cookie = getCookie(c, CART_COOKIE);
  if (!cookie || !TOKEN_PATTERN.test(cookie)) throw new DomainError("cart_not_found");
  return cookie;
}

export const checkoutRoutes = new OpenAPIHono()
  .openapi(priceRoute, async (c) => {
    const { choices, subscriptionSeats, extras, discountCode } = c.req.valid("json");
    const token = cartToken(c);
    const input = { token, choices: await choicesOf(choices, performanceIds()), subscriptionSeats, extras, discountCode };
    const price = await countingGuesses(
      c,
      discountCode,
      () => quoteCheckout(input),
      (p) => p.code === "not_found",
    );
    return c.json(priceView(price), 200);
  })
  .openapi(checkoutRoute, async (c) => {
    const body = c.req.valid("json");
    const cookie = cartToken(c);

    const performanceIdOf = performanceIds();
    const choices = await choicesOf(body.choices, performanceIdOf);
    const placeNames: NonNullable<CheckoutInput["placeNames"]>[number][] = [];
    for (const { ticketTypeId, names, ...at } of body.placeNames)
      placeNames.push({ performanceId: await performanceIdOf(at), ticketTypeId, names });

    const order: CheckoutInput = {
      token: cookie,
      buyer: {
        firstName: body.buyer.firstName,
        lastName: body.buyer.lastName,
        email: normalizeEmail(body.buyer.email),
        phone: body.buyer.phone ?? null,
      },
      locale: body.locale,
      choices,
      placeNames,
      flexNames: body.flexNames,
      subscriptionSeats: body.subscriptionSeats,
      extras: body.extras,
      discountCode: body.discountCode,
      expectedTotalCents: body.expectedTotalCents,
    };
    const placed = await countingGuesses(c, body.discountCode, () => checkout(order));
    // The basket is an order now; the browser keeps the link, not the cookie.
    deleteCookie(c, CART_COOKIE, { path: "/" });
    return c.json({ token: cookie, number: placed.number, status: placed.status, totalCents: placed.totalCents }, 200);
  });
