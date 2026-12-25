import { OpenAPIHono, z } from "@hono/zod-openapi";
import { MAX_FLEX_DATES, MAX_PERSONS, MAX_VISITS, PASS_SALES, PASS_SCANS, TICKET_PRICINGS, TICKET_VISIBILITIES } from "@/core/events";
import {
  EarlyZonePricesSchema,
  IdParams,
  LocalizedTextSchema,
  RequiredLocalizedTextSchema,
  TicketTypeDatesSchema,
  TicketTypeSchema,
  ZonePricesSchema,
  actorOf,
  defineRoute,
  ticketTypeJson,
} from "../kit";
import { type StaffEnv } from "../middleware";
import { MAX_PRICE_CENTS } from "@/core/money";
import { createTicketType, deleteTicketType, reorderTicketTypes, updateTicketType } from "@/modules/events";

// Ticket types of an event (design doc 03 §ticket_type). Needs events.manage.

const limit = z.number().int().min(1).max(1000).nullable();

const fields = {
  name: RequiredLocalizedTextSchema,
  description: LocalizedTextSchema.transform((t) => Object.fromEntries(Object.entries(t).filter(([, v]) => v))),
  pricing: z.enum(TICKET_PRICINGS),
  priceCents: z.number().int().min(0).max(MAX_PRICE_CENTS).nullable(),
  zonePrices: ZonePricesSchema,
  visibility: z.enum(TICKET_VISIBILITIES),
  minPerOrder: limit,
  maxPerOrder: limit,
  maxPerPerformance: z.number().int().min(1).max(100_000).nullable(),
  requiresAttendeeName: z.boolean(),
  buyerCanRename: z.boolean(),
  dates: TicketTypeDatesSchema.min(1).max(1000).nullable(),
  passScan: z.enum(PASS_SCANS).nullable(),
  passSaleUntil: z.enum(PASS_SALES),
  visits: z.number().int().min(2).max(MAX_VISITS).nullable(),
  flexDates: z.number().int().min(2).max(MAX_FLEX_DATES).nullable(),
  reentry: z.boolean(),
  persons: z.number().int().min(1).max(MAX_PERSONS),
  earlyPriceCents: z.number().int().min(1).max(MAX_PRICE_CENTS).nullable(),
  earlyZonePrices: EarlyZonePricesSchema,
  earlyUntil: z.iso
    .datetime({ offset: true })
    .transform((s) => new Date(s))
    .nullable(),
  earlyQuantity: z.number().int().min(1).max(100_000).nullable(),
};

const CreateSchema = z
  .object({
    ...fields,
    description: fields.description.default({}),
    priceCents: fields.priceCents.default(null),
    zonePrices: fields.zonePrices.default({}),
    visibility: fields.visibility.default("public"),
    minPerOrder: fields.minPerOrder.default(null),
    maxPerOrder: fields.maxPerOrder.default(null),
    maxPerPerformance: fields.maxPerPerformance.default(null),
    requiresAttendeeName: fields.requiresAttendeeName.default(false),
    buyerCanRename: fields.buyerCanRename.default(false),
    dates: fields.dates.default(null),
    passScan: fields.passScan.default(null),
    passSaleUntil: fields.passSaleUntil.default("first_date"),
    visits: fields.visits.default(null),
    flexDates: fields.flexDates.default(null),
    reentry: fields.reentry.default(false),
    persons: fields.persons.default(1),
    earlyPriceCents: fields.earlyPriceCents.default(null),
    earlyZonePrices: fields.earlyZonePrices.default({}),
    earlyUntil: fields.earlyUntil.default(null),
    earlyQuantity: fields.earlyQuantity.default(null),
  })
  .openapi("CreateTicketType");
const PatchSchema = z.object(fields).partial().openapi("TicketTypePatch", { description: "Only the fields to change." });

const RULES = [
  "price_required",
  "price_not_allowed",
  "price_too_high",
  "min_above_max",
  "zone_price_invalid",
  "ticket_type_dates_invalid",
  "pass_dates_invalid",
  "early_price_invalid",
  "persons_invalid",
  "visits_invalid",
  "flex_dates_invalid",
] as const;

const createRouteDef = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "post",
  path: "/events/{id}/ticket-types",
  summary: "Add a ticket type",
  params: IdParams,
  body: CreateSchema,
  ok: [201, "Created, at the end", TicketTypeSchema],
  errors: ["invalid_request", ...RULES, "event_not_found"],
});

const patchRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "patch",
  path: "/ticket-types/{id}",
  summary: "Change a ticket type",
  description: "Switching to `free` drops the price.",
  params: IdParams,
  body: PatchSchema,
  ok: [200, "Saved", TicketTypeSchema],
  errors: ["invalid_request", ...RULES, "ticket_type_not_found", "ticket_type_date_sold", "pass_sold", "ticket_type_persons_sold"],
});

const deleteRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "delete",
  path: "/ticket-types/{id}",
  summary: "Delete a ticket type of a draft event",
  params: IdParams,
  ok: [204, "Deleted"],
  errors: ["ticket_type_not_found", "event_not_draft", "event_has_orders"],
});

const orderRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "put",
  path: "/events/{id}/ticket-types/order",
  summary: "Reorder ticket types",
  params: IdParams,
  body: z.object({ ids: z.array(z.uuid()).max(100) }).openapi("TicketTypeOrder"),
  ok: [200, "In the new order", z.object({ ticketTypes: z.array(TicketTypeSchema) })],
  errors: ["ticket_types_mismatch", "event_not_found"],
});

export const ticketTypesRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(createRouteDef, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(ticketTypeJson(await createTicketType(id, c.req.valid("json"), actorOf(c))), 201);
  })
  .openapi(patchRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(ticketTypeJson(await updateTicketType(id, c.req.valid("json"), actorOf(c))), 200);
  })
  .openapi(deleteRoute, async (c) => {
    await deleteTicketType(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  })
  .openapi(orderRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json({ ticketTypes: (await reorderTicketTypes(id, c.req.valid("json").ids, actorOf(c))).map(ticketTypeJson) }, 200);
  });
