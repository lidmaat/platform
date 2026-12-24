import { OpenAPIHono, z } from "@hono/zod-openapi";
import { ROUTES } from "@/core/constants";
import { DomainError } from "@/core/errors";
import { PERFORMANCE_STATUSES, TICKET_VISIBILITIES } from "@/core/events";
import { MAX_PRICE_CENTS } from "@/core/money";
import { MAX_SUBSCRIPTION_DATES, MAX_SUBSCRIPTION_RATES, MIN_SUBSCRIPTION_DATES, SUBSCRIPTION_STATUSES } from "@/core/subscriptions";
import {
  createSubscription,
  deleteSubscription,
  getSubscription,
  listRenewals,
  listSubscriptions,
  remindRenewals,
  startRenewal,
  type Subscription,
  updateSubscription,
} from "@/modules/subscriptions";
import { can } from "@/core/security/permissions";
import { actorOf, defineRoute, IdParams, iso, LocalizedTextSchema, orNull, RequiredLocalizedTextSchema, ZonePricesSchema } from "../kit";
import type { StaffEnv } from "../middleware";

// Subscriptions ("abonnementen"): one numbered seat on a list of dates. Changing them needs events.manage. Buying one is in
// cart.ts and checkout.ts, selling at the desk in orders.ts.

const instant = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const optionalText = LocalizedTextSchema.transform((t) => Object.fromEntries(Object.entries(t).filter(([, v]) => v)));

const rate = {
  name: RequiredLocalizedTextSchema,
  description: optionalText.default({}),
  priceCents: z.number().int().min(1).max(MAX_PRICE_CENTS).openapi({ description: "For one seat on all dates together, in cents." }),
  zonePrices: ZonePricesSchema.default({}),
  visibility: z.enum(TICKET_VISIBILITIES).default("public"),
  requiresAttendeeName: z.boolean().default(false),
  buyerCanRename: z.boolean().default(false),
};

const fields = {
  name: RequiredLocalizedTextSchema,
  description: optionalText,
  performanceIds: z.array(z.uuid()).min(MIN_SUBSCRIPTION_DATES).max(MAX_SUBSCRIPTION_DATES).openapi({
    description: "Its dates, also of different events, all with the same seating plan. Fixed once someone ordered.",
  }),
  salesStartAt: instant.nullable(),
  salesEndAt: instant.nullable().openapi({ description: "Null: until the first date starts (never later)." }),
  rates: z
    .array(z.object({ id: z.uuid().optional(), ...rate }))
    .max(MAX_SUBSCRIPTION_RATES)
    .openapi({ description: "All of them, in the order buyers see them; without an id: a new one." }),
};

const CreateSchema = z
  .object({
    ...fields,
    description: fields.description.default({}),
    salesStartAt: fields.salesStartAt.default(null),
    salesEndAt: fields.salesEndAt.default(null),
    rates: fields.rates.default([]),
  })
  .openapi("CreateSubscription");
const PatchSchema = z
  .object({ ...fields, status: z.enum(SUBSCRIPTION_STATUSES) })
  .partial()
  .openapi("SubscriptionPatch", { description: "Only the fields to change." });

const SubscriptionSchema = z
  .object({
    id: z.uuid(),
    slug: z.string().openapi({ description: "Its page is `/s/<slug>`; set once from the name.", example: "seizoen-2027-2028" }),
    name: LocalizedTextSchema,
    description: LocalizedTextSchema,
    status: z.enum(SUBSCRIPTION_STATUSES),
    seatingPlanId: z.uuid(),
    salesStartAt: orNull(z.iso.datetime()),
    salesEndAt: orNull(z.iso.datetime()),
    dates: z.array(
      z.object({
        performanceId: z.uuid(),
        eventSlug: z.string(),
        performanceSlug: z.string(),
        eventTitle: LocalizedTextSchema,
        startsAt: z.iso.datetime(),
        status: z.enum(PERFORMANCE_STATUSES),
      }),
    ),
    rates: z.array(
      z.object({
        id: z.uuid(),
        name: LocalizedTextSchema,
        description: LocalizedTextSchema,
        priceCents: z.number().int(),
        zonePrices: ZonePricesSchema,
        visibility: z.enum(TICKET_VISIBILITIES),
        requiresAttendeeName: z.boolean(),
        buyerCanRename: z.boolean(),
      }),
    ),
    sold: z.number().int().openapi({ description: "Seats sold, each once however many dates." }),
    locked: z.boolean().openapi({ description: "There are orders, baskets or renewals: the dates are fixed." }),
    renewsId: orNull(z.uuid()).openapi({ description: "The previous subscription, whose buyers may keep their seats." }),
    renewUntil: orNull(z.iso.datetime()),
  })
  .openapi("Subscription");

const view = (s: Subscription): z.infer<typeof SubscriptionSchema> => ({
  ...s,
  salesStartAt: iso(s.salesStartAt),
  salesEndAt: iso(s.salesEndAt),
  renewUntil: iso(s.renewUntil),
  dates: s.dates.map((d) => ({
    performanceId: d.performanceId,
    eventSlug: d.eventSlug,
    performanceSlug: d.performanceSlug,
    eventTitle: d.eventTitle,
    startsAt: iso(d.startsAt),
    status: d.status,
  })),
});

const RULES = [
  "invalid_request",
  "subscription_dates_invalid",
  "subscription_period",
  "price_required",
  "price_too_high",
  "zone_price_invalid",
] as const;

const listRoute = defineRoute({
  perm: "orders.view",
  tag: "Subscriptions",
  method: "get",
  path: "/subscriptions",
  summary: "Subscriptions",
  ok: [
    200,
    "Newest first",
    z.object({
      subscriptions: z.array(
        SubscriptionSchema.pick({ id: true, slug: true, name: true, status: true, sold: true }).extend({ dates: z.number().int() }),
      ),
    }),
  ],
});

const getRoute = defineRoute({
  perm: "orders.view",
  tag: "Subscriptions",
  method: "get",
  path: "/subscriptions/{id}",
  summary: "One subscription",
  params: IdParams,
  ok: [200, "The subscription", SubscriptionSchema],
  errors: ["subscription_not_found"],
});

const createRoute = defineRoute({
  perm: "events.manage",
  tag: "Subscriptions",
  method: "post",
  path: "/subscriptions",
  summary: "Add a subscription",
  description: "As a draft: buyers see it once its status is `published`.",
  body: CreateSchema,
  ok: [201, "Created", SubscriptionSchema],
  errors: RULES,
});

const patchRoute = defineRoute({
  perm: "events.manage",
  tag: "Subscriptions",
  method: "patch",
  path: "/subscriptions/{id}",
  summary: "Change a subscription",
  params: IdParams,
  body: PatchSchema,
  ok: [200, "Saved", SubscriptionSchema],
  errors: [...RULES, "subscription_not_found", "ticket_type_not_found", "subscription_has_orders", "subscription_not_ready"],
});

const deleteRoute = defineRoute({
  perm: "events.manage",
  tag: "Subscriptions",
  method: "delete",
  path: "/subscriptions/{id}",
  summary: "Delete a subscription",
  description: "Only without orders, baskets and renewals.",
  params: IdParams,
  ok: [204, "Deleted"],
  errors: ["subscription_not_found", "subscription_has_orders"],
});

const SeatNameSchema = z.object({ seatKey: z.string(), groupKind: z.string(), groupLabel: z.string(), label: z.string() });

const renewalsRoute = defineRoute({
  perm: "orders.view",
  tag: "Subscriptions",
  method: "get",
  path: "/subscriptions/{id}/renewals",
  summary: "Who may renew",
  params: IdParams,
  ok: [
    200,
    "By name",
    z.object({
      renewals: z.array(
        z
          .object({
            id: z.uuid(),
            status: z.enum(["open", "ordering", "renewed", "over"]),
            buyerName: z.string(),
            buyerEmail: orNull(z.string()),
            previousOrder: z.object({ id: z.uuid(), number: z.string() }),
            seatKeys: z.array(z.string()),
            order: orNull(z.object({ id: z.uuid(), number: z.string() })),
            page: orNull(z.string()).openapi({ description: "The personal page of this subscriber; null without `orders.create`." }),
          })
          .openapi("SubscriptionRenewal"),
      ),
    }),
  ],
  errors: ["subscription_not_found"],
});

const startRoute = defineRoute({
  perm: "events.manage",
  tag: "Subscriptions",
  method: "put",
  path: "/subscriptions/{id}/renewals",
  summary: "Let last season's subscribers keep their seats",
  description:
    "Blocks the seats of everyone who has the subscription `fromId`, on all dates of this one, until `until`, and mails each of them " +
    "a personal link. Seats that are not free on every date are in `missed`. Again: changes the last day.",
  params: IdParams,
  body: z.object({ fromId: z.uuid(), until: instant }),
  ok: [
    200,
    "Started",
    z.object({
      renewals: z.number().int(),
      seats: z.number().int(),
      mailed: z.number().int(),
      missed: z.array(z.object({ orderId: z.uuid(), number: z.string(), buyerName: z.string(), seats: z.array(SeatNameSchema) })),
    }),
  ],
  errors: ["invalid_request", "subscription_not_found", "subscription_not_on_sale", "renewal_invalid"],
});

const remindRoute = defineRoute({
  perm: "events.manage",
  tag: "Subscriptions",
  method: "post",
  path: "/subscriptions/{id}/renewals/remind",
  summary: "Send the renewal link again",
  description: "To everyone who has not renewed yet.",
  params: IdParams,
  ok: [200, "Sent", z.object({ mailed: z.number().int() })],
  errors: ["subscription_not_found", "renewal_closed"],
});

export const subscriptionsRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(listRoute, async (c) =>
    c.json(
      {
        subscriptions: (await listSubscriptions()).map(({ id, slug, name, status, sold, dates }) => ({
          id,
          slug,
          name,
          status,
          sold,
          dates,
        })),
      },
      200,
    ),
  )
  .openapi(getRoute, async (c) => {
    const found = await getSubscription({ id: c.req.valid("param").id });
    if (!found) throw new DomainError("subscription_not_found");
    return c.json(view(found), 200);
  })
  .openapi(createRoute, async (c) => c.json(view(await createSubscription(c.req.valid("json"), actorOf(c))), 201))
  .openapi(patchRoute, async (c) => c.json(view(await updateSubscription(c.req.valid("param").id, c.req.valid("json"), actorOf(c))), 200))
  .openapi(deleteRoute, async (c) => {
    await deleteSubscription(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  })
  .openapi(renewalsRoute, async (c) => {
    const found = await getSubscription({ id: c.req.valid("param").id });
    if (!found) throw new DomainError("subscription_not_found");
    const mayShare = can(c.get("staff").role, "orders.create");
    const renewals = (await listRenewals(found.id)).map(({ token, ...r }) => ({
      ...r,
      page: mayShare && token ? ROUTES.publicRenewal(found.slug, token) : null,
    }));
    return c.json({ renewals }, 200);
  })
  .openapi(startRoute, async (c) => c.json(await startRenewal(c.req.valid("param").id, c.req.valid("json"), actorOf(c)), 200))
  .openapi(remindRoute, async (c) => c.json({ mailed: await remindRenewals(c.req.valid("param").id, actorOf(c)) }, 200));
