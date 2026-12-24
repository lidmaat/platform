import { OpenAPIHono, z } from "@hono/zod-openapi";
import { MAX_PRICE_CENTS } from "@/core/money";
import { createExtra, deleteExtra, listExtras, saveTicketLimits, updateExtra } from "@/modules/events";
import { actorOf, defineRoute, IdParams, LocalizedTextSchema, orNull, RequiredLocalizedTextSchema } from "../kit";
import { type StaffEnv } from "../middleware";

// What an event sells next to its tickets, and the limits its ticket types share. Needs events.manage. Ordering extras is in
// checkout.ts and orders.ts.

const docs = {
  stock: "For the whole event; null = unlimited. Orders that wait for payment count too.",
  active: "Off: not sold anymore; what was bought stays valid.",
};

const fields = {
  name: RequiredLocalizedTextSchema,
  description: LocalizedTextSchema.transform((t) => Object.fromEntries(Object.entries(t).filter(([, v]) => v))),
  priceCents: z.number().int().min(0).max(MAX_PRICE_CENTS),
  stock: z.number().int().min(0).max(1_000_000).nullable(),
  maxPerOrder: z.number().int().min(1).max(100).nullable(),
  active: z.boolean(),
};

const CreateSchema = z
  .object({
    ...fields,
    description: fields.description.default({}),
    stock: fields.stock.default(null),
    maxPerOrder: fields.maxPerOrder.default(null),
    active: fields.active.default(true),
  })
  .openapi("CreateExtra");
const PatchSchema = z.object(fields).partial().openapi("ExtraPatch", { description: "Only the fields to change." });

const ExtraSchema = z
  .object({
    id: z.uuid(),
    name: LocalizedTextSchema.openapi({ example: { nl: "Parkeerticket", en: "Parking" } }),
    description: LocalizedTextSchema,
    priceCents: z.number().int(),
    stock: orNull(z.number().int()).openapi({ description: docs.stock }),
    maxPerOrder: orNull(z.number().int()),
    active: z.boolean().openapi({ description: docs.active }),
    sold: z.number().int().openapi({ description: "In orders that are paid or wait for payment, without the cancelled ones." }),
    handedOut: z.number().int(),
    revenueCents: z.number().int(),
  })
  .openapi("Extra");

const TicketLimitsSchema = z
  .object({
    limits: z
      .array(
        z.object({
          maxPerPerformance: z
            .number()
            .int()
            .min(1)
            .max(100_000)
            .openapi({ description: "Places per date, for these ticket types together." }),
          ticketTypeIds: z.array(z.uuid()).min(2).max(100),
        }),
      )
      .max(50),
  })
  .openapi("TicketLimits");

const listRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "get",
  path: "/events/{id}/extras",
  summary: "Extras of an event",
  params: IdParams,
  ok: [200, "Oldest first, as buyers see them", z.object({ extras: z.array(ExtraSchema) })],
});

const createExtraRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "post",
  path: "/events/{id}/extras",
  summary: "Add an extra",
  description: "Something to buy next to tickets: a drink voucher, parking. Each one that is bought gets its own code, handed out once.",
  params: IdParams,
  body: CreateSchema,
  ok: [201, "Created", ExtraSchema],
  errors: ["invalid_request", "event_not_found"],
});

const patchRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "patch",
  path: "/extras/{id}",
  summary: "Change an extra",
  description: "Orders that were placed keep their price.",
  params: IdParams,
  body: PatchSchema,
  ok: [200, "Saved", ExtraSchema],
  errors: ["invalid_request", "extra_not_found"],
});

const deleteRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "delete",
  path: "/extras/{id}",
  summary: "Delete an extra that was never ordered",
  params: IdParams,
  ok: [204, "Deleted"],
  errors: ["extra_not_found", "extra_has_orders"],
});

const limitsRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "put",
  path: "/events/{id}/ticket-limits",
  summary: "Set the limits that ticket types share",
  description: "Replaces all of them. They count per date, online and at the box office, next to each ticket type's own maximum.",
  params: IdParams,
  body: TicketLimitsSchema,
  ok: [200, "Saved", TicketLimitsSchema],
  errors: ["invalid_request", "event_not_found", "ticket_limit_types_invalid"],
});

export const extrasRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(listRoute, async (c) => c.json({ extras: await listExtras(c.req.valid("param").id) }, 200))
  .openapi(createExtraRoute, async (c) => c.json(await createExtra(c.req.valid("param").id, c.req.valid("json"), actorOf(c)), 201))
  .openapi(patchRoute, async (c) => c.json(await updateExtra(c.req.valid("param").id, c.req.valid("json"), actorOf(c)), 200))
  .openapi(deleteRoute, async (c) => {
    await deleteExtra(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  })
  .openapi(limitsRoute, async (c) => {
    const { limits } = c.req.valid("json");
    return c.json({ limits: await saveTicketLimits(c.req.valid("param").id, limits, actorOf(c)) }, 200);
  });
