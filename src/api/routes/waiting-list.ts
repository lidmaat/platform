import { OpenAPIHono, z } from "@hono/zod-openapi";
import { DomainError } from "@/core/errors";
import { normalizeEmail, SLUG } from "@/core/text";
import { findPublicPerformanceId } from "@/modules/events";
import { TOKEN_PATTERN } from "@/modules/orders";
import { joinWaitingList, leaveWaitingList, openOffer, removeFromWaitingList } from "@/modules/waiting-list";
import { actorOf, defineRoute, IdParams, LocaleSchema, safeText } from "../kit";
import { limitPerIp, PUBLIC_LIMITS, type StaffEnv } from "../middleware";
import { setCartCookie } from "./cart";

// The waiting list of a sold-out date. No login: who joins gets a secret link by mail (`/w/<token>`), and that opens and ends
// their place on the list. The offers themselves are made in src/modules/waiting-list.

const TokenBody = z.object({ token: z.string().regex(TOKEN_PATTERN) }).openapi("WaitingListToken");

const joinRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("waiting-list-join", PUBLIC_LIMITS.waitingListJoin, { inTests: false }),
  tag: "Waiting list",
  method: "post",
  path: "/waiting-list",
  summary: "Join the waiting list of a date",
  description:
    "For a sold-out date of an event with a waiting list. With numbered seats `quantity` says how many, otherwise `tickets` which " +
    "ticket types. The mail has the link to the place on the list. An address that is on it already gets that mail again and " +
    "stays where it was; the answer is the same.",
  body: z
    .object({
      eventSlug: z.string().regex(SLUG),
      performanceSlug: z.string().regex(/^\d{4}-\d{2}-\d{2}-\d{4}$/),
      firstName: safeText(80).min(1),
      lastName: safeText(80).min(1),
      email: z.string().trim().pipe(z.email().max(254)),
      locale: LocaleSchema,
      quantity: z.number().int().min(1).max(100).optional(),
      tickets: z
        .array(z.object({ ticketTypeId: z.uuid(), quantity: z.number().int().min(0).max(100) }))
        .max(20)
        .optional(),
    })
    .openapi("JoinWaitingList"),
  ok: [202, "On the list; a mail is on its way"],
  errors: [
    "invalid_request",
    "performance_not_found",
    "performance_not_on_sale",
    "waiting_list_closed",
    "ticket_type_not_found",
    "ticket_type_limit",
    "no_seats_chosen",
    "cart_full",
    "too_many_requests",
  ],
});

const openRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("cart-write", PUBLIC_LIMITS.cartWrite),
  tag: "Waiting list",
  method: "post",
  path: "/waiting-list/open",
  summary: "Continue with offered places",
  description: "Makes the offered places the basket of this browser (cookie), to check out with. Any other basket is let go.",
  body: TokenBody,
  ok: [200, "The event to check out for", z.object({ eventSlug: z.string() })],
  errors: ["waiting_list_not_found", "waiting_list_no_offer"],
});

const leaveRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("cart-write", PUBLIC_LIMITS.cartWrite),
  tag: "Waiting list",
  method: "post",
  path: "/waiting-list/leave",
  summary: "Leave the waiting list",
  description: "Places that were offered go to the next one.",
  body: TokenBody,
  ok: [204, "Off the list"],
  errors: ["waiting_list_not_found", "waiting_list_no_offer"],
});

const removeRoute = defineRoute({
  perm: "orders.create",
  tag: "Waiting list",
  method: "delete",
  path: "/waiting-list-entries/{id}",
  summary: "Take someone off a waiting list",
  description: "They get no mail. Places that were offered to them go to the next one.",
  params: IdParams,
  ok: [204, "Off the list"],
  errors: ["waiting_list_not_found", "waiting_list_no_offer"],
});

export const waitingListRoutes = new OpenAPIHono()
  .openapi(joinRoute, async (c) => {
    const { eventSlug, performanceSlug, email, ...body } = c.req.valid("json");
    const performanceId = await findPublicPerformanceId(eventSlug, performanceSlug);
    if (!performanceId) throw new DomainError("performance_not_found");
    await joinWaitingList({ ...body, performanceId, email: normalizeEmail(email) });
    return c.body(null, 202);
  })
  .openapi(openRoute, async (c) => {
    const { cartToken, expiresAt, eventSlug } = await openOffer(c.req.valid("json").token);
    setCartCookie(c, cartToken, expiresAt);
    return c.json({ eventSlug }, 200);
  })
  .openapi(leaveRoute, async (c) => {
    await leaveWaitingList(c.req.valid("json").token);
    return c.body(null, 204);
  });

export const waitingListStaffRoutes = new OpenAPIHono<StaffEnv>().openapi(removeRoute, async (c) => {
  await removeFromWaitingList(c.req.valid("param").id, actorOf(c));
  return c.body(null, 204);
});
