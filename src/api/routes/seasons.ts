import { DomainError } from "@/core/errors";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import { createSeason, deleteSeason, getSeason, listSeasons, updateSeason } from "@/modules/seasons";
import { actorOf, defineRoute, IdParams, LocalizedTextSchema, RequiredLocalizedTextSchema } from "../kit";
import type { StaffEnv } from "../middleware";

// Seasons (design doc 03 §season): periods the organization chooses, never overlapping.
// Needs events.manage.

const SeasonSchema = z
  .object({
    id: z.uuid(),
    name: LocalizedTextSchema.openapi({ example: { nl: "Seizoen 2027–2028", en: "Season 2027–2028" } }),
    slug: z.string().openapi({ description: "For the public season page; set once from the name.", example: "seizoen-2027-2028" }),
    startsOn: z.iso.date().openapi({ example: "2027-09-01" }),
    endsOn: z.iso.date().openapi({ description: "Inclusive.", example: "2028-08-31" }),
  })
  .openapi("Season");

const CreateSchema = z
  .object({ name: RequiredLocalizedTextSchema, startsOn: z.iso.date(), endsOn: z.iso.date() })
  .refine((s) => s.endsOn >= s.startsOn, { path: ["endsOn"], message: "Ends before it starts" })
  .openapi("CreateSeason");
const PatchSchema = z
  .object({ name: RequiredLocalizedTextSchema, startsOn: z.iso.date(), endsOn: z.iso.date() })
  .partial()
  .openapi("SeasonPatch", { description: "Only the fields to change." });

const listRoute = defineRoute({
  perm: "events.manage",
  tag: "Seasons",
  method: "get",
  path: "/seasons",
  summary: "Seasons",
  ok: [200, "Newest first", z.object({ seasons: z.array(SeasonSchema) })],
});

const getRoute = defineRoute({
  perm: "events.manage",
  tag: "Seasons",
  method: "get",
  path: "/seasons/{id}",
  summary: "One season",
  params: IdParams,
  ok: [200, "The season", SeasonSchema],
  errors: ["season_not_found"],
});

const createSeasonRoute = defineRoute({
  perm: "events.manage",
  tag: "Seasons",
  method: "post",
  path: "/seasons",
  summary: "Add a season",
  body: CreateSchema,
  ok: [201, "Created", SeasonSchema],
  errors: ["invalid_request", "season_dates", "season_overlap"],
});

const patchRoute = defineRoute({
  perm: "events.manage",
  tag: "Seasons",
  method: "patch",
  path: "/seasons/{id}",
  summary: "Change a season",
  params: IdParams,
  body: PatchSchema,
  ok: [200, "Saved", SeasonSchema],
  errors: ["invalid_request", "season_dates", "season_overlap", "season_not_found"],
});

const deleteRoute = defineRoute({
  perm: "events.manage",
  tag: "Seasons",
  method: "delete",
  path: "/seasons/{id}",
  summary: "Delete a season",
  description: "Only while no event belongs to it.",
  params: IdParams,
  ok: [204, "Deleted"],
  errors: ["season_not_found", "season_in_use"],
});

export const seasonsRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(listRoute, async (c) => c.json({ seasons: await listSeasons() }, 200))
  .openapi(getRoute, async (c) => {
    const found = await getSeason(c.req.valid("param").id);
    if (!found) throw new DomainError("season_not_found");
    return c.json(found, 200);
  })
  .openapi(createSeasonRoute, async (c) => c.json(await createSeason(c.req.valid("json"), actorOf(c)), 201))
  .openapi(patchRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await updateSeason(id, c.req.valid("json"), actorOf(c)), 200);
  })
  .openapi(deleteRoute, async (c) => {
    await deleteSeason(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  });
