import { OpenAPIHono, z } from "@hono/zod-openapi";
import { DISCOUNT_CODE, DISCOUNT_KINDS, normalizeCode } from "@/core/discounts";
import { DomainError } from "@/core/errors";
import { MAX_PRICE_CENTS } from "@/core/money";
import { createDiscount, deleteDiscount, type Discount, getDiscount, listDiscounts, updateDiscount } from "@/modules/discounts";
import { actorOf, defineRoute, IdParams, iso, LocalizedTextSchema, orNull, RequiredLocalizedTextSchema } from "../kit";
import type { StaffEnv } from "../middleware";

// Discounts ("kortingen"), by themselves or with a code. Needs events.manage. What an order gets is in cart.ts, checkout.ts and
// orders.ts.

const MAX_TARGETS = 500;
const limit = z.number().int().min(1).max(100_000).nullable();
const instant = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const ids = z.array(z.uuid()).max(MAX_TARGETS).default([]);

const docs = {
  code: "Who types it at checkout gets the discount; capitals do not matter. Null: it counts by itself.",
  value: "A whole percentage (1–100), or cents off every ticket.",
  combinable: "Counts together with the other combinable ones. One that is not is alone on its order: the buyer gets whichever saves most.",
  allTickets: "False: only for the events, subscriptions and ticket types in `targets`. The conditions count those tickets too.",
  minTickets: "From this many tickets in the order.",
  minDates: "From this many different dates in the order; a pass or subscription counts all of its dates.",
  maxTicketsPerOrder: "At most this many tickets of an order get it, the dearest first.",
  maxUses: "At most this many orders; one that runs out or is cancelled gives it back.",
  validUntil: "The first moment it no longer counts.",
};

const InputSchema = z
  .object({
    name: RequiredLocalizedTextSchema.openapi({ description: "Buyers see it.", example: { nl: "Groepskorting", en: "Group discount" } }),
    code: z
      .string()
      .transform(normalizeCode)
      .refine((c) => DISCOUNT_CODE.test(c), "3 to 30 letters, digits, - or _")
      .nullable()
      .default(null)
      .openapi({ description: docs.code, example: "LEDEN" }),
    active: z.boolean().default(true),
    kind: z.enum(DISCOUNT_KINDS),
    value: z.number().int().min(1).max(MAX_PRICE_CENTS).openapi({ description: docs.value }),
    combinable: z.boolean().default(false).openapi({ description: docs.combinable }),
    allTickets: z.boolean().default(true).openapi({ description: docs.allTickets }),
    targets: z.object({ eventIds: ids, subscriptionIds: ids, ticketTypeIds: ids }).default({
      eventIds: [],
      subscriptionIds: [],
      ticketTypeIds: [],
    }),
    minTickets: limit.default(null).openapi({ description: docs.minTickets }),
    minDates: limit.default(null).openapi({ description: docs.minDates }),
    maxTicketsPerOrder: limit.default(null).openapi({ description: docs.maxTicketsPerOrder }),
    maxUses: limit.default(null).openapi({ description: docs.maxUses }),
    validFrom: instant.nullable().default(null),
    validUntil: instant.nullable().default(null).openapi({ description: docs.validUntil }),
  })
  .refine((d) => d.kind !== "percentage" || d.value <= 100, { path: ["value"], message: "At most 100%" })
  .refine((d) => !d.validFrom || !d.validUntil || d.validFrom < d.validUntil, { path: ["validUntil"], message: "Ends before it starts" })
  .openapi("DiscountInput");

const DiscountSchema = z
  .object({
    id: z.uuid(),
    name: LocalizedTextSchema,
    code: orNull(z.string()).openapi({ description: docs.code }),
    active: z.boolean(),
    kind: z.enum(DISCOUNT_KINDS),
    value: z.number().int().openapi({ description: docs.value }),
    combinable: z.boolean().openapi({ description: docs.combinable }),
    allTickets: z.boolean().openapi({ description: docs.allTickets }),
    targets: z.object({ eventIds: z.array(z.uuid()), subscriptionIds: z.array(z.uuid()), ticketTypeIds: z.array(z.uuid()) }),
    minTickets: orNull(z.number().int()).openapi({ description: docs.minTickets }),
    minDates: orNull(z.number().int()).openapi({ description: docs.minDates }),
    maxTicketsPerOrder: orNull(z.number().int()).openapi({ description: docs.maxTicketsPerOrder }),
    maxUses: orNull(z.number().int()).openapi({ description: docs.maxUses }),
    validFrom: orNull(z.iso.datetime()),
    validUntil: orNull(z.iso.datetime()).openapi({ description: docs.validUntil }),
    uses: z.number().int().openapi({ description: "Orders placed with it that still stand." }),
  })
  .openapi("Discount");

const view = (d: Discount): z.infer<typeof DiscountSchema> => ({ ...d, validFrom: iso(d.validFrom), validUntil: iso(d.validUntil) });

const listRoute = defineRoute({
  perm: "events.manage",
  tag: "Discounts",
  method: "get",
  path: "/discounts",
  summary: "Discounts",
  ok: [200, "Newest first", z.object({ discounts: z.array(DiscountSchema) })],
});

const getRoute = defineRoute({
  perm: "events.manage",
  tag: "Discounts",
  method: "get",
  path: "/discounts/{id}",
  summary: "One discount",
  params: IdParams,
  ok: [200, "The discount", DiscountSchema],
  errors: ["discount_not_found"],
});

const createDiscountRoute = defineRoute({
  perm: "events.manage",
  tag: "Discounts",
  method: "post",
  path: "/discounts",
  summary: "Add a discount",
  body: InputSchema,
  ok: [201, "Created", DiscountSchema],
  errors: ["invalid_request", "discount_code_taken", "discount_target_not_found"],
});

const putRoute = defineRoute({
  perm: "events.manage",
  tag: "Discounts",
  method: "put",
  path: "/discounts/{id}",
  summary: "Change a discount",
  description: "Replaces all of it; what is left out gets its default. Orders that were placed keep what they got.",
  params: IdParams,
  body: InputSchema,
  ok: [200, "Saved", DiscountSchema],
  errors: ["invalid_request", "discount_not_found", "discount_code_taken", "discount_target_not_found"],
});

const deleteRoute = defineRoute({
  perm: "events.manage",
  tag: "Discounts",
  method: "delete",
  path: "/discounts/{id}",
  summary: "Delete a discount",
  description: "Orders that were placed keep what they got.",
  params: IdParams,
  ok: [204, "Deleted"],
  errors: ["discount_not_found"],
});

export const discountsRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(listRoute, async (c) => c.json({ discounts: (await listDiscounts()).map(view) }, 200))
  .openapi(getRoute, async (c) => {
    const found = await getDiscount(c.req.valid("param").id);
    if (!found) throw new DomainError("discount_not_found");
    return c.json(view(found), 200);
  })
  .openapi(createDiscountRoute, async (c) => c.json(view(await createDiscount(c.req.valid("json"), actorOf(c))), 201))
  .openapi(putRoute, async (c) => c.json(view(await updateDiscount(c.req.valid("param").id, c.req.valid("json"), actorOf(c))), 200))
  .openapi(deleteRoute, async (c) => {
    await deleteDiscount(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  });
