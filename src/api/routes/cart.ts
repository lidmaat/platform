import { OpenAPIHono, z } from "@hono/zod-openapi";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { CART_COOKIE } from "@/core/orders";
import { SLUG } from "@/core/text";
import { DomainError } from "@/core/errors";
import { env } from "@/env";
import { findPublicPerformanceId } from "@/modules/events";
import { MAX_FLEX_DATES } from "@/core/events";
import {
  addFlexPass,
  removeFlexPass,
  type Cart,
  emptyCart,
  getCart,
  hasOpenCart,
  holdSeats,
  holdSubscription,
  releaseSeats,
  setPlaces,
  TOKEN_PATTERN,
} from "@/modules/orders";
import { KEY } from "@/seating/layout";
import { defineRoute, IdParams, GivenDiscountsSchema, iso, LocalizedTextSchema, orNull, PassDatesSchema } from "../kit";
import { PUBLIC_LIMITS, countPerIp, limitPerIp, networkHolds } from "../middleware";
import type { Context } from "hono";

// The buyer's basket (design doc 05 §3): seats held for a few minutes. No login: the basket's secret
// lives in an httpOnly cookie that the pages never read; the API answers with what is in it.
// Everything about seats and timing is decided in src/modules/orders, in a transaction.

const MAX_SEATS_PER_REQUEST = 50;

const CartSeatSchema = z
  .object({
    eventSlug: z.string(),
    performanceSlug: z.string(),
    startsAt: z.iso.datetime().openapi({ description: "Start of the performance." }),
    seatKey: z.string(),
    groupKind: z.enum(["row", "table"]).openapi({ description: "What `groupLabel` is: a row or a table." }),
    groupLabel: z.string().openapi({ example: "F" }),
    label: z.string().openapi({ example: "12" }),
    zoneKey: orNull(z.string()),
    ticketTypeId: orNull(z.uuid()),
    unitPriceCents: z.number().int(),
  })
  .openapi("CartSeat");

const CartPlaceSchema = z
  .object({
    eventSlug: z.string(),
    performanceSlug: z.string(),
    startsAt: z.iso.datetime().openapi({ description: "Start of the performance." }),
    ticketTypeId: z.uuid(),
    ticketTypeName: LocalizedTextSchema,
    passDates: PassDatesSchema,
    quantity: z.number().int().positive().openapi({ description: "Tickets; a family ticket is one." }),
    persons: z.number().int().openapi({ description: "How many people (and places) one ticket is for." }),
    unitPriceCents: z.number().int(),
  })
  .openapi("CartPlace");

const CartSchema = z
  .object({
    expiresAt: z.iso.datetime().openapi({ description: "When the basket stops holding its seats. Never extended." }),
    discounts: GivenDiscountsSchema,
    totalCents: z.number().int().openapi({ description: "Discounts taken off." }),
    seats: z.array(CartSeatSchema),
    places: z
      .array(CartPlaceSchema)
      .openapi({ description: "Places without a seat (free seating), one entry per ticket type and performance." }),
    flexPasses: z
      .array(
        z
          .object({
            id: z.uuid().openapi({ description: "To take it out of the basket, and for its name in `flexNames` at the checkout." }),
            eventSlug: z.string(),
            ticketTypeId: z.uuid(),
            ticketTypeName: LocalizedTextSchema,
            dates: z.array(z.iso.datetime()).openapi({ description: "The start of each chosen date." }),
            unitPriceCents: z.number().int(),
          })
          .openapi("CartFlexPass"),
      )
      .openapi({ description: "Flex passes, each with a place on the dates chosen for it." }),
    subscription: orNull(
      z
        .object({
          slug: z.string(),
          name: LocalizedTextSchema,
          dates: z.array(z.object({ eventTitle: LocalizedTextSchema, startsAt: z.iso.datetime() })),
          seats: z.array(CartSeatSchema).openapi({
            description: "Each seat once, with the address of its first date; `unitPriceCents` is for all dates together.",
          }),
        })
        .openapi("CartSubscription"),
    ).openapi({ description: "Set: the basket holds seats on all dates of this subscription, and nothing else." }),
  })
  .openapi("Cart");

const seatView = (s: Cart["seats"][number]) => ({
  eventSlug: s.eventSlug,
  performanceSlug: s.performanceSlug,
  startsAt: iso(s.startsAt),
  seatKey: s.seatKey,
  groupKind: s.groupKind === "table" ? ("table" as const) : ("row" as const),
  groupLabel: s.groupLabel,
  label: s.label,
  zoneKey: s.zoneKey,
  ticketTypeId: s.ticketTypeId,
  unitPriceCents: s.unitPriceCents,
});

const view = (cart: Cart) => ({
  expiresAt: iso(cart.expiresAt),
  discounts: cart.discounts.map(({ name, code, amountCents }) => ({ name, code, amountCents })),
  totalCents: cart.totalCents,
  places: cart.places.map((p) => ({
    eventSlug: p.eventSlug,
    performanceSlug: p.performanceSlug,
    startsAt: iso(p.startsAt),
    ticketTypeId: p.ticketTypeId,
    ticketTypeName: p.ticketTypeName,
    passDates: p.passDates && p.passDates.map((d) => ({ ...d, startsAt: iso(d.startsAt) })),
    quantity: p.quantity,
    persons: p.persons,
    unitPriceCents: p.unitPriceCents,
  })),
  seats: cart.seats.map(seatView),
  flexPasses: cart.flexPasses.map(({ dates, ...f }) => ({ ...f, dates: dates.map((d) => iso(d.startsAt)) })),
  subscription: cart.subscription && {
    slug: cart.subscription.slug,
    name: cart.subscription.name,
    dates: cart.subscription.dates.map((d) => ({ ...d, startsAt: iso(d.startsAt) })),
    seats: cart.subscription.seats.map(seatView),
  },
});

const performanceAddress = {
  eventSlug: z.string().regex(SLUG).openapi({ example: "peter-pan" }),
  performanceSlug: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}-\d{4}$/)
    .openapi({ example: "2027-03-14-2000" }),
};

const SeatsBody = z
  .object({
    ...performanceAddress,
    seatKeys: z.array(z.string().regex(KEY)).min(1).max(MAX_SEATS_PER_REQUEST),
    allowSingles: z.boolean().optional().openapi({ description: "Holding only: choose anyway after `single_seat` advised against it." }),
  })
  .openapi("CartSeats");

const PlacesBody = z
  .object({
    ...performanceAddress,
    ticketTypeId: z.uuid(),
    quantity: z.number().int().min(0).max(MAX_SEATS_PER_REQUEST).openapi({
      description:
        "How many tickets of this type the basket should hold; 0 removes them. A family ticket is one, and holds a place for each of its people.",
    }),
  })
  .openapi("CartPlaces");

const FlexPassBody = z
  .object({
    eventSlug: performanceAddress.eventSlug,
    ticketTypeId: z.uuid(),
    performanceSlugs: z.array(performanceAddress.performanceSlug).min(2).max(MAX_FLEX_DATES),
  })
  .openapi("CartFlexPassChoice");

const SubscriptionBody = z
  .object({
    slug: z.string().regex(SLUG).openapi({ example: "seizoen-2027-2028" }),
    seatKeys: z.array(z.string().regex(KEY)).max(MAX_SEATS_PER_REQUEST).openapi({
      description: "All the seats the basket should hold, on every date; seats left out are given back.",
    }),
    renewalToken: z.string().regex(TOKEN_PATTERN).optional().openapi({
      description: "The secret of a personal renewal link (`/s/<slug>/renew/<token>`): sells the seats kept for that subscriber.",
    }),
  })
  .openapi("CartSubscriptionSeats");

const subscriptionRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("cart-write", PUBLIC_LIMITS.cartWrite),
  tag: "Cart",
  method: "put",
  path: "/cart/subscription",
  summary: "Hold seats of a subscription",
  description:
    "Sets which seats of a subscription the basket holds, on all its dates at once. The first ones start the basket (cookie) and " +
    "its timer. All or nothing: a seat that is not free on every date gives `seat_taken` (`errors[].path` = seat key) and nothing changes.",
  body: SubscriptionBody,
  ok: [200, "The basket as it is now", CartSchema],
  errors: [
    "subscription_not_found",
    "subscription_not_on_sale",
    "renewal_not_found",
    "renewal_closed",
    "seat_not_found",
    "seat_taken",
    "seat_not_for_sale",
    "cart_full",
    "cart_other_event",
    "cart_not_found",
    "too_many_held",
  ],
});

const getCartRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("cart-read", PUBLIC_LIMITS.cartRead),
  tag: "Cart",
  method: "get",
  path: "/cart",
  summary: "The basket",
  description: "What the buyer's basket holds, or `null` when there is none (or its time is over).",
  ok: [200, "The basket", z.object({ cart: orNull(CartSchema) }).openapi("CartAnswer")],
});

const emptyRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("cart-write", PUBLIC_LIMITS.cartWrite),
  tag: "Cart",
  method: "delete",
  path: "/cart",
  summary: "Empty the basket",
  description: "Gives back everything in the basket and ends it. Without a basket there is nothing to do; an order is not touched.",
  ok: [204, "There is no basket any more"],
});

const holdRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("cart-write", PUBLIC_LIMITS.cartWrite),
  tag: "Cart",
  method: "post",
  path: "/cart/seats",
  summary: "Hold seats",
  description:
    "Holds seats of a performance for a few minutes. The first seat starts the basket (cookie) and its timer; " +
    "later seats join it and end with it. All or nothing: when anyone was faster, `seat_taken` lists the seats (`errors[].path` = seat key) and nothing changes.",
  body: SeatsBody,
  ok: [200, "The basket with the new seats", CartSchema],
  errors: [
    "performance_not_found",
    "performance_not_on_sale",
    "seat_not_found",
    "seat_taken",
    "seat_not_for_sale",
    "cart_full",
    "cart_other_event",
    "too_many_held",
  ],
});

const placesRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("cart-write", PUBLIC_LIMITS.cartWrite),
  tag: "Cart",
  method: "post",
  path: "/cart/places",
  summary: "Hold places without a seat",
  description:
    "Sets how many places of a ticket type the basket holds at a performance with free seating (no seating plan). " +
    "The first one starts the basket (cookie) and its timer, like seats. All or nothing: when fewer are left, " +
    "`places_not_available` says how many in `errors[0].message` and nothing changes.",
  body: PlacesBody,
  ok: [200, "The basket as it is now", CartSchema],
  errors: [
    "performance_not_found",
    "performance_not_on_sale",
    "places_not_for_sale",
    "places_not_available",
    "ticket_type_not_found",
    "cart_full",
    "cart_other_event",
    "cart_not_found",
    "too_many_held",
  ],
});

const flexPassRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("cart-write", PUBLIC_LIMITS.cartWrite),
  tag: "Cart",
  method: "post",
  path: "/cart/flex-passes",
  summary: "Add a flex pass",
  description:
    "Puts one flex pass in the basket, with a place on each of the chosen dates. All or nothing: `places_not_available` has the " +
    "full dates (`errors[].path` = the performance's slug) and nothing changes.",
  body: FlexPassBody,
  ok: [200, "The basket as it is now", CartSchema],
  errors: [
    "performance_not_found",
    "performance_not_on_sale",
    "places_not_for_sale",
    "places_not_available",
    "ticket_type_not_found",
    "flex_choice_invalid",
    "cart_full",
    "cart_other_event",
    "too_many_held",
  ],
});

const removeFlexPassRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("cart-write", PUBLIC_LIMITS.cartWrite),
  tag: "Cart",
  method: "delete",
  path: "/cart/flex-passes/{id}",
  summary: "Take a flex pass out of the basket",
  params: IdParams,
  ok: [200, "The basket without it", CartSchema],
  errors: ["cart_not_found"],
});

const releaseRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("cart-write", PUBLIC_LIMITS.cartWrite),
  tag: "Cart",
  method: "post",
  path: "/cart/seats/release",
  summary: "Give seats back",
  description: "Gives seats of the basket back. The basket's timer does not change.",
  body: SeatsBody,
  ok: [200, "The basket without these seats", CartSchema],
  errors: ["performance_not_found", "cart_not_found", "cart_other_event"],
});

/** New baskets per network (each holds seats for minutes): off in tests, where every request has one address. */
const newBaskets = countPerIp("new-basket", PUBLIC_LIMITS.newBasket, { inTests: false });

/** The basket token of this request, if it looks like one. */
function tokenOf(c: Context): string | null {
  const token = getCookie(c, CART_COOKIE);
  return token && TOKEN_PATTERN.test(token) ? token : null;
}

/** The token of this request's open basket: a cookie that opens none starts a new basket, and counts as one. */
async function openTokenOf(c: Context): Promise<string | null> {
  const token = tokenOf(c);
  return token && (await hasOpenCart(token)) ? token : null;
}

/** The basket token, over when the basket is: a cookie that outlives its basket is only a leftover. */
export function setCartCookie(c: Context, token: string, expires: Date) {
  setCookie(c, CART_COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: env().APP_URL.startsWith("https:"),
    path: "/",
    expires,
  });
}

/** Puts `tickets` more in the basket through `fill`, within the limits per network; a new basket gets its cookie. */
async function fillCart(c: Context, tickets: number, fill: (token: string | null) => Promise<Cart>) {
  const token = await openTokenOf(c);
  if (!token) newBaskets.refuseWhenOver(c.req.raw.headers);
  // Its own basket is not counted (one order's tickets at most): the other baskets of the network plus this choice.
  networkHolds.refuseWhenOver(c.req.raw.headers, token, tickets);
  const cart = await fill(token);
  networkHolds.record(c.req.raw.headers, cart.token ?? token!, cart);
  if (cart.token) newBaskets.count(c.req.raw.headers);
  // Every time: a basket that started again, or an offer that lost its extra time, ends at another moment.
  setCartCookie(c, cart.token ?? token!, cart.expiresAt);
  return view(cart);
}

export const cartRoutes = new OpenAPIHono()
  .openapi(getCartRoute, async (c) => {
    const token = tokenOf(c);
    const cart = token ? await getCart(token) : null;
    if (token && !cart) deleteCookie(c, CART_COOKIE, { path: "/" });
    return c.json({ cart: cart ? view(cart) : null }, 200);
  })
  .openapi(emptyRoute, async (c) => {
    const token = tokenOf(c);
    if (token) {
      await emptyCart(token);
      // Its places no longer count for this network.
      networkHolds.record(c.req.raw.headers, token, { seats: [], places: [], flexPasses: [], subscription: null, expiresAt: new Date() });
      deleteCookie(c, CART_COOKIE, { path: "/" });
    }
    return c.body(null, 204);
  })
  .openapi(holdRoute, async (c) => {
    const { eventSlug, performanceSlug, seatKeys, allowSingles } = c.req.valid("json");
    const performanceId = await findPublicPerformanceId(eventSlug, performanceSlug);
    if (!performanceId) throw new DomainError("performance_not_found");
    return c.json(await fillCart(c, seatKeys.length, (token) => holdSeats({ token, performanceId, seatKeys, allowSingles })), 200);
  })
  .openapi(placesRoute, async (c) => {
    const { eventSlug, performanceSlug, ticketTypeId, quantity } = c.req.valid("json");
    const performanceId = await findPublicPerformanceId(eventSlug, performanceSlug);
    if (!performanceId) throw new DomainError("performance_not_found");
    return c.json(await fillCart(c, quantity, (token) => setPlaces({ token, performanceId, ticketTypeId, quantity })), 200);
  })
  .openapi(flexPassRoute, async (c) => {
    const { eventSlug, performanceSlugs, ticketTypeId } = c.req.valid("json");
    const slugs = new Map<string, string>();
    for (const slug of performanceSlugs) {
      const id = await findPublicPerformanceId(eventSlug, slug);
      if (!id) throw new DomainError("performance_not_found");
      slugs.set(id, slug);
    }
    if (slugs.size !== performanceSlugs.length) throw new DomainError("flex_choice_invalid");
    try {
      return c.json(await fillCart(c, 1, (token) => addFlexPass({ token, ticketTypeId, performanceIds: [...slugs.keys()] })), 200);
    } catch (err) {
      if (!(err instanceof DomainError) || err.code !== "places_not_available") throw err;
      throw new DomainError(
        err.code,
        err.problems.map((p) => ({ ...p, path: slugs.get(p.path) ?? p.path })),
      );
    }
  })
  .openapi(removeFlexPassRoute, async (c) => {
    const token = tokenOf(c);
    if (!token) throw new DomainError("cart_not_found");
    const cart = await removeFlexPass(token, c.req.valid("param").id);
    networkHolds.record(c.req.raw.headers, token, cart);
    return c.json(view(cart), 200);
  })
  .openapi(subscriptionRoute, async (c) => {
    const { slug, seatKeys, renewalToken } = c.req.valid("json");
    return c.json(await fillCart(c, seatKeys.length, (token) => holdSubscription({ token, slug, seatKeys, renewalToken })), 200);
  })
  .openapi(releaseRoute, async (c) => {
    const { eventSlug, performanceSlug, seatKeys } = c.req.valid("json");
    const token = tokenOf(c);
    const performanceId = await findPublicPerformanceId(eventSlug, performanceSlug);
    if (!performanceId) throw new DomainError("performance_not_found");
    if (!token) throw new DomainError("cart_not_found");
    const cart = await releaseSeats(token, performanceId, seatKeys);
    networkHolds.record(c.req.raw.headers, token, cart);
    return c.json(view(cart), 200);
  });
