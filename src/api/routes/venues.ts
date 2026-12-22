import { DomainError } from "@/core/errors";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import { MAX_NAME_LENGTH, MAX_NOTES_LENGTH } from "@/core/constants";
import { createVenue, deleteVenue, getVenue, listVenues, updateVenue } from "@/modules/venues";
import { AddressSchema, IdParams, LayoutDoc, actorOf, defineRoute, iso, orNull, safeText } from "../kit";
import { type StaffEnv } from "../middleware";
import {
  createSeatingPlan,
  deleteSeatingPlan,
  getSeatingPlan,
  importSeatingPlan,
  listSeatingPlans,
  renameSeatingPlan,
  saveSeatingPlanLayout,
  type SeatingPlanSummary,
} from "@/modules/venues";

// Venues (design doc 03 §venue): where performances happen. Needs venues.manage.

const VenueSchema = z
  .object({
    id: z.uuid(),
    name: z.string().openapi({ example: "Grote zaal" }),
    address: orNull(AddressSchema),
    notes: z.string().nullable().openapi({ description: "Internal, never shown to visitors." }),
    defaultCapacity: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "Free seating capacity suggested for new performances.", example: 120 }),
    archived: z.boolean().openapi({ description: "Hidden from choices; existing events keep it." }),
  })
  .openapi("Venue");

const emptyAsNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const fields = {
  name: safeText(MAX_NAME_LENGTH).min(1),
  address: orNull(AddressSchema),
  notes: z.preprocess(emptyAsNull, safeText(MAX_NOTES_LENGTH, { multiline: true }).nullable()).openapi({ type: ["string", "null"] }),
  defaultCapacity: z.number().int().min(1).max(100_000).nullable(),
};

const CreateSchema = z
  .object({
    ...fields,
    address: fields.address.default(null),
    notes: fields.notes.default(null),
    defaultCapacity: fields.defaultCapacity.default(null),
  })
  .openapi("CreateVenue");
const PatchSchema = z
  .object({ ...fields, archived: z.boolean() })
  .partial()
  .openapi("VenuePatch", { description: "Only the fields to change. `archived: true` archives, `false` restores." });

const listRoute = defineRoute({
  perm: "venues.manage",
  tag: "Venues",
  method: "get",
  path: "/venues",
  summary: "Venues",
  query: z.object({ archived: z.enum(["true", "false"]).optional().openapi({ description: "`true`: also archived ones." }) }),
  ok: [200, "Active venues by name", z.object({ venues: z.array(VenueSchema) })],
});

const getRoute = defineRoute({
  perm: "venues.manage",
  tag: "Venues",
  method: "get",
  path: "/venues/{id}",
  summary: "One venue",
  params: IdParams,
  ok: [200, "The venue", VenueSchema],
  errors: ["venue_not_found"],
});

const createVenueRoute = defineRoute({
  perm: "venues.manage",
  tag: "Venues",
  method: "post",
  path: "/venues",
  summary: "Add a venue",
  body: CreateSchema,
  ok: [201, "Created", VenueSchema],
  errors: ["invalid_request", "venue_name_taken"],
});

const patchRoute = defineRoute({
  perm: "venues.manage",
  tag: "Venues",
  method: "patch",
  path: "/venues/{id}",
  summary: "Change, archive or restore a venue",
  params: IdParams,
  body: PatchSchema,
  ok: [200, "Saved", VenueSchema],
  errors: ["invalid_request", "venue_not_found", "venue_name_taken"],
});

const deleteRoute = defineRoute({
  perm: "venues.manage",
  tag: "Venues",
  method: "delete",
  path: "/venues/{id}",
  summary: "Delete a venue",
  description: "Only while nothing uses it; otherwise archive it.",
  params: IdParams,
  ok: [204, "Deleted"],
  errors: ["venue_not_found", "venue_in_use"],
});

export const venuesRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(listRoute, async (c) => {
    const includeArchived = c.req.valid("query").archived === "true";
    return c.json({ venues: await listVenues({ includeArchived }) }, 200);
  })
  .openapi(getRoute, async (c) => {
    const found = await getVenue(c.req.valid("param").id);
    if (!found) throw new DomainError("venue_not_found");
    return c.json(found, 200);
  })
  .openapi(createVenueRoute, async (c) => c.json(await createVenue(c.req.valid("json"), actorOf(c)), 201))
  .openapi(patchRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await updateVenue(id, c.req.valid("json"), actorOf(c)), 200);
  })
  .openapi(deleteRoute, async (c) => {
    await deleteVenue(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  });

// Seating plans of a venue (design doc 03 §seating_plan, format in src/seating/layout.ts).
// Needs venues.manage.

const IssueSchema = z.object({ code: z.string(), path: z.string() });

const SummarySchema = z
  .object({
    id: z.uuid(),
    venueId: z.uuid(),
    name: z.string(),
    seatCount: z.number().int(),
    issueCount: z.number().int().openapi({ description: "How many things still block using the plan." }),
    revision: z.number().int().openapi({ description: "Send it back when saving the layout." }),
    updatedAt: z.iso.datetime(),
  })
  .openapi("SeatingPlanSummary");

const PlanSchema = SummarySchema.extend({
  layout: LayoutDoc,
  issues: z.array(IssueSchema).openapi({ description: "What still blocks using the plan (a draft may have these)." }),
}).openapi("SeatingPlan");

const name = safeText(MAX_NAME_LENGTH).min(1);

// `message` = the problem code, `path` = where, as JSON ({row, column, cell} or {table}).

const summaryJson = (p: SeatingPlanSummary) => ({ ...p, updatedAt: iso(p.updatedAt) });

const listPlansRoute = defineRoute({
  perm: "venues.manage",
  tag: "Seating plans",
  method: "get",
  path: "/venues/{id}/seating-plans",
  summary: "Seating plans of a venue",
  params: IdParams,
  ok: [200, "By name", z.object({ seatingPlans: z.array(SummarySchema) })],
});

const createPlanRoute = defineRoute({
  perm: "venues.manage",
  tag: "Seating plans",
  method: "post",
  path: "/venues/{id}/seating-plans",
  summary: "Add an empty seating plan",
  params: IdParams,
  body: z.object({ name }).openapi("CreateSeatingPlan"),
  ok: [201, "Created", PlanSchema],
  errors: ["venue_not_found"],
});

const importRoute = defineRoute({
  perm: "venues.manage",
  tag: "Seating plans",
  method: "post",
  path: "/venues/{id}/seating-plans/import",
  summary: "Import a seating plan",
  description: "Format `grid-v1`: the grid of cells of the previous system (src/modules/venues/import-grid.ts). Up to 2 MB.",
  params: IdParams,
  body: z.object({ format: z.literal("grid-v1"), name: name.optional(), data: z.unknown() }).openapi("ImportSeatingPlan"),
  ok: [201, "Imported", PlanSchema],
  // `import_failed` has one `errors` entry per cell that could not be read.
  errors: ["import_failed", "venue_not_found"],
});

const getPlanRoute = defineRoute({
  perm: "venues.manage",
  tag: "Seating plans",
  method: "get",
  path: "/seating-plans/{id}",
  summary: "One seating plan, with its working copy",
  params: IdParams,
  ok: [200, "The plan", PlanSchema],
  errors: ["seating_plan_not_found"],
});

const layoutRoute = defineRoute({
  perm: "venues.manage",
  tag: "Seating plans",
  method: "put",
  path: "/seating-plans/{id}/layout",
  summary: "Save the working copy",
  description: "Send the `revision` you loaded; if someone saved in between, 409 `revision_conflict`. Up to 2 MB.",
  params: IdParams,
  body: z.object({ revision: z.number().int().min(1), layout: LayoutDoc }).openapi("SaveSeatingLayout"),
  ok: [200, "Saved: the plan without its layout, with the new revision and the counts", SummarySchema],
  errors: ["invalid_request", "seating_plan_not_found", "revision_conflict"],
});

// For the performance dialog: choosing a plan needs events.manage, not venues.manage.
const previewRoute = defineRoute({
  perm: "events.manage",
  tag: "Seating plans",
  method: "get",
  path: "/seating-plans/{id}/preview",
  summary: "A seating plan's drawing, to choose it for a performance",
  description: "Needs events.manage instead of venues.manage. The working copy as it is now.",
  params: IdParams,
  ok: [200, "The plan", z.object({ id: z.uuid(), name: z.string(), layout: LayoutDoc }).openapi("SeatingPlanPreview")],
  errors: ["seating_plan_not_found"],
});

const renameRoute = defineRoute({
  perm: "venues.manage",
  tag: "Seating plans",
  method: "patch",
  path: "/seating-plans/{id}",
  summary: "Rename a seating plan",
  params: IdParams,
  body: z.object({ name }).openapi("RenameSeatingPlan"),
  ok: [200, "Renamed", PlanSchema],
  errors: ["seating_plan_not_found"],
});

const deletePlanRoute = defineRoute({
  perm: "venues.manage",
  tag: "Seating plans",
  method: "delete",
  path: "/seating-plans/{id}",
  summary: "Delete a seating plan",
  params: IdParams,
  ok: [204, "Deleted"],
  errors: ["seating_plan_not_found", "seating_plan_in_use"],
});

const planJson = <T extends SeatingPlanSummary>(p: T) => ({ ...p, updatedAt: iso(p.updatedAt) });

export const seatingPlansRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(listPlansRoute, async (c) => c.json({ seatingPlans: (await listSeatingPlans(c.req.valid("param").id)).map(summaryJson) }, 200))
  .openapi(createPlanRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(planJson(await createSeatingPlan(id, c.req.valid("json").name, actorOf(c))), 201);
  })
  .openapi(importRoute, async (c) => {
    const { id } = c.req.valid("param");
    const { name: wanted, data } = c.req.valid("json");
    return c.json(planJson(await importSeatingPlan(id, { name: wanted, data }, actorOf(c))), 201);
  })
  .openapi(getPlanRoute, async (c) => {
    const plan = await getSeatingPlan(c.req.valid("param").id);
    if (!plan) throw new DomainError("seating_plan_not_found");
    return c.json(planJson(plan), 200);
  })
  .openapi(previewRoute, async (c) => {
    const plan = await getSeatingPlan(c.req.valid("param").id);
    if (!plan) throw new DomainError("seating_plan_not_found");
    return c.json({ id: plan.id, name: plan.name, layout: plan.layout }, 200);
  })
  .openapi(layoutRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(summaryJson(await saveSeatingPlanLayout(id, c.req.valid("json"))), 200);
  })
  .openapi(renameRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(planJson(await renameSeatingPlan(id, c.req.valid("json").name, actorOf(c))), 200);
  })
  .openapi(deletePlanRoute, async (c) => {
    await deleteSeatingPlan(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  });
