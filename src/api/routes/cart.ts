import { OpenAPIHono, z } from "@hono/zod-openapi";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { CART_COOKIE } from "@/core/orders";
import { SLUG } from "@/core/text";
import { DomainError } from "@/core/errors";
import { env } from "@/env";
import { findPublicPerformanceId } from "@/modules/events";
import { type Cart, getCart, hasOpenCart, holdSeats, releaseSeats, setPlaces, TOKEN_PATTERN } from "@/modules/orders";
import { KEY } from "@/seating/layout";
import { defineRoute, iso, LocalizedTextSchema, orNull } from "../kit";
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
    quantity: z.number().int().positive(),
    unitPriceCents: z.number().int(),
  })
  .openapi("CartPlace");

const CartSchema = z
  .object({
    expiresAt: z.iso.datetime().openapi({ description: "When the basket stops holding its seats. Never extended." }),
    totalCents: z.number().int(),
    seats: z.array(CartSeatSchema),
    places: z
      .array(CartPlaceSchema)
      .openapi({ description: "Places without a seat (free seating), one entry per ticket type and performance." }),
  })
  .openapi("Cart");

const view = (cart: Cart) => ({
  expiresAt: iso(cart.expiresAt),
  totalCents: cart.totalCents,
  places: cart.places.map((p) => ({
    eventSlug: p.eventSlug,
    performanceSlug: p.performanceSlug,
    startsAt: iso(p.startsAt),
    ticketTypeId: p.ticketTypeId,
    ticketTypeName: p.ticketTypeName,
    quantity: p.quantity,
    unitPriceCents: p.unitPriceCents,
  })),
  seats: cart.seats.map((s) => ({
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
  })),
});

const SeatsBody = z
  .object({
    eventSlug: z.string().regex(SLUG).openapi({ example: "peter-pan" }),
    performanceSlug: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}-\d{4}$/)
      .openapi({ example: "2027-03-14-2000" }),
    seatKeys: z.array(z.string().regex(KEY)).min(1).max(MAX_SEATS_PER_REQUEST),
    allowSingles: z.boolean().optional().openapi({ description: "Holding only: choose anyway after `single_seat` advised against it." }),
  })
  .openapi("CartSeats");

const PlacesBody = z
  .object({
    eventSlug: z.string().regex(SLUG).openapi({ example: "peter-pan" }),
    performanceSlug: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}-\d{4}$/)
      .openapi({ example: "2027-03-14-2000" }),
    ticketTypeId: z.uuid(),
    quantity: z
      .number()
      .int()
      .min(0)
      .max(MAX_SEATS_PER_REQUEST)
      .openapi({ description: "How many the basket should hold of this ticket type; 0 removes them." }),
  })
  .openapi("CartPlaces");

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
    "Sets how many places of a ticket type the basket holds at a performance with free seating (a capacity, no seating plan). " +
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
  errors: ["performance_not_found", "cart_not_found"],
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
function setCartCookie(c: Context, token: string, expires: Date) {
  setCookie(c, CART_COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure: env().APP_URL.startsWith("https:"),
    path: "/",
    expires,
  });
}

export const cartRoutes = new OpenAPIHono()
  .openapi(getCartRoute, async (c) => {
    const token = tokenOf(c);
    const cart = token ? await getCart(token) : null;
    if (token && !cart) deleteCookie(c, CART_COOKIE, { path: "/" });
    return c.json({ cart: cart ? view(cart) : null }, 200);
  })
  .openapi(holdRoute, async (c) => {
    const { eventSlug, performanceSlug, seatKeys, allowSingles } = c.req.valid("json");
    const performanceId = await findPublicPerformanceId(eventSlug, performanceSlug);
    if (!performanceId) throw new DomainError("performance_not_found");
    const token = await openTokenOf(c);
    if (!token) newBaskets.refuseWhenOver(c.req.raw.headers);
    networkHolds.refuseWhenOver(c.req.raw.headers, token, seatKeys.length);
    const cart = await holdSeats({ token, performanceId, seatKeys, allowSingles });
    networkHolds.record(c.req.raw.headers, cart.token ?? token!, cart);
    if (cart.token) {
      newBaskets.count(c.req.raw.headers);
      setCartCookie(c, cart.token, cart.expiresAt);
    }
    return c.json(view(cart), 200);
  })
  .openapi(placesRoute, async (c) => {
    const { eventSlug, performanceSlug, ticketTypeId, quantity } = c.req.valid("json");
    const performanceId = await findPublicPerformanceId(eventSlug, performanceSlug);
    if (!performanceId) throw new DomainError("performance_not_found");
    const token = await openTokenOf(c);
    if (!token) newBaskets.refuseWhenOver(c.req.raw.headers);
    // Its own basket is not counted (one order's tickets at most): the other baskets of the network plus this choice.
    networkHolds.refuseWhenOver(c.req.raw.headers, token, quantity);
    const cart = await setPlaces({ token, performanceId, ticketTypeId, quantity });
    networkHolds.record(c.req.raw.headers, cart.token ?? token!, cart);
    if (cart.token) {
      newBaskets.count(c.req.raw.headers);
      setCartCookie(c, cart.token, cart.expiresAt);
    }
    return c.json(view(cart), 200);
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
