import { DomainError } from "@/core/errors";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import {
  EVENT_STATUSES,
  EVENT_VISIBILITIES,
  MAX_OFFER_HOURS,
  MAX_TIME_SLOTS,
  PERFORMANCE_STATUSES,
  PUBLISH_PROBLEMS,
  PUBLISH_WARNINGS,
} from "@/core/events";
import { LOCALES } from "@/core/locale";
import { MAX_SLUG_LENGTH, SLUG } from "@/core/text";
import { isPlausibleDate } from "@/core/time";
import {
  changeEventStatus,
  createEvent,
  createPerformance,
  createTimeSlots,
  deleteEvent,
  deletePerformance,
  duplicateEvent,
  getEvent,
  getPublishCheck,
  listEvents,
  slugAvailable,
  type EventDetail,
  type Performance,
  updateEvent,
  updatePerformance,
} from "@/modules/events";
import { movePerformance } from "@/modules/orders";
import {
  FileSchema,
  IdParams,
  LocalizedTextSchema,
  RequiredLocalizedTextSchema,
  ticketTypeJson,
  TicketTypeSchema,
  actorOf,
  defineRoute,
  iso,
  orNull,
} from "../kit";
import { type StaffEnv } from "../middleware";

// Events and performances (design doc 03 §event, §performance). Needs events.manage.

const instant = z.iso
  .datetime({ offset: true })
  .refine(isPlausibleDate, "Not between 2000 and 2100")
  .openapi({ example: "2027-03-14T20:00:00+01:00" });
const optionalText = LocalizedTextSchema.transform((t) => Object.fromEntries(Object.entries(t).filter(([, v]) => v)));

const RichTextSchema = z
  .object({ type: z.literal("doc"), content: z.array(z.unknown()) })
  .passthrough()
  .openapi("RichText", {
    description:
      "A TipTap document. Allowed: paragraph, heading (level 2–3), bullet/ordered list, blockquote, horizontal rule, " +
      "hard break, image (`attrs.fileId` of an upload with purpose `image`, `attrs.alt`); marks bold, italic, " +
      "link (http, https, mailto). Anything else is dropped.",
  });

const PerformanceSchema = z
  .object({
    id: z.uuid(),
    slug: z.string().openapi({ description: "Start on the organization's clocks; in the URL.", example: "2027-03-14-2000" }),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime().nullable(),
    doorsOpenAt: z.iso.datetime().nullable(),
    venueId: z.uuid().nullable(),
    capacity: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "Free seating places; null = unlimited, or none next to a seating plan." }),
    seatingPlanId: z.uuid().nullable().openapi({ description: "Seating plan of the venue (numbered seats); null = none." }),
    seatingPlanVersionId: z.uuid().nullable().openapi({
      description:
        "The frozen copy of the plan that is sold, set when the event is published. Editing the plan afterwards does not change it.",
    }),
    label: LocalizedTextSchema.openapi({ example: { nl: "Première" } }),
    status: z.enum(PERFORMANCE_STATUSES),
    timeSlot: z.boolean().openapi({
      description: "A time slot: sold until it ends, shown to buyers under its day, and scanned together with the others of its day.",
    }),
  })
  .openapi("Performance");

const EventZoneSchema = z
  .object({
    key: z.string().openapi({ description: "The zone key in the seating plans; ticket types' `zonePrices` use it." }),
    name: LocalizedTextSchema,
    color: z.string().openapi({ example: "#0e5a66" }),
    seatCount: z.number().int(),
  })
  .openapi("EventZone");

const EventSchema = z
  .object({
    id: z.uuid(),
    slug: z.string().openapi({ example: "peter-pan" }),
    title: LocalizedTextSchema,
    subtitle: LocalizedTextSchema,
    description: z
      .partialRecord(z.enum(LOCALES), RichTextSchema)
      .openapi({ description: "Per language; a missing language falls back to the default one." }),
    descriptionImages: z.record(z.uuid(), FileSchema).openapi({ description: "The images the description shows, by file id." }),
    image: orNull(FileSchema).openapi({ description: "Main image (16:9)." }),
    status: z.enum(EVENT_STATUSES),
    publishedAt: z.iso.datetime().nullable().openapi({ description: "First publication." }),
    visibility: z.enum(EVENT_VISIBILITIES),
    preventSingleSeats: z.boolean().openapi({ description: "Buyers cannot leave a single seat free when a better choice exists." }),
    waitingList: z.boolean().openapi({ description: "Buyers can put themselves on a waiting list for a sold-out date." }),
    offerHours: z.number().int().openapi({ description: "How long someone on that list has to take places that came free." }),
    seasonId: z.uuid().nullable(),
    duplicatedFromEventId: z.uuid().nullable(),
    performances: z.array(PerformanceSchema),
    ticketTypes: z.array(TicketTypeSchema).openapi({ description: "In the order buyers see them." }),
    zones: z.array(EventZoneSchema).openapi({
      description: "The seating zones of the performances' plans (the frozen copy once published): where ticket types can differ in price.",
    }),
    hasNameCard: z.boolean().openapi({ description: "It has a name card design (GET /events/{id}/name-card)." }),
  })
  .openapi("Event");

const EventSummarySchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    title: LocalizedTextSchema,
    status: z.enum(EVENT_STATUSES),
    visibility: z.enum(EVENT_VISIBILITIES),
    seasonId: z.uuid().nullable(),
    performanceCount: z.number().int(),
    firstStartsAt: z.iso.datetime().nullable(),
    lastStartsAt: z.iso.datetime().nullable(),
  })
  .openapi("EventSummary");

const CreateEventSchema = z.object({ title: RequiredLocalizedTextSchema, seasonId: z.uuid().nullable().optional() }).openapi("CreateEvent");

const SlugSchema = z.string().trim().toLowerCase().max(MAX_SLUG_LENGTH).regex(SLUG, "Use lowercase letters, digits and dashes");

const EventPatchSchema = z
  .object({
    title: RequiredLocalizedTextSchema,
    subtitle: optionalText,
    slug: SlugSchema.openapi({ description: "The old slug keeps redirecting." }),
    seasonId: z.uuid().nullable(),
    visibility: z.enum(EVENT_VISIBILITIES),
    preventSingleSeats: z.boolean(),
    waitingList: z.boolean(),
    offerHours: z.number().int().min(1).max(MAX_OFFER_HOURS),
    imageFileId: z
      .uuid()
      .nullable()
      .openapi({ description: "Main image: an upload with purpose `image` (crop it to 16:9 while uploading). `null` removes it." }),
    description: z
      .object(
        Object.fromEntries(LOCALES.map((l) => [l, RichTextSchema.nullable().optional()])) as Record<
          (typeof LOCALES)[number],
          z.ZodOptional<z.ZodNullable<typeof RichTextSchema>>
        >,
      )
      .openapi({ description: "Only the languages to change; `null` removes a language." }),
  })
  .partial()
  .openapi("EventPatch", { description: "Only the fields to change." });

const performanceFields = {
  startsAt: instant,
  endsAt: instant.nullable(),
  doorsOpenAt: instant.nullable(),
  venueId: z.uuid().nullable(),
  capacity: z.number().int().min(1).max(100_000).nullable().openapi({
    description:
      "`null` = unlimited places. Omit to take the venue's default capacity (unlimited when it has none; no free places with a seating plan).",
  }),
  seatingPlanId: z
    .uuid()
    .nullable()
    .openapi({
      description:
        "A seating plan of the performance's venue. Omitted on a new performance: the plan another performance of the event in that venue has. " +
        "Choosing one also gives it to the event's other performances in that venue without a plan. Cannot change once frozen (published).",
    }),
  label: optionalText,
  status: z.enum(PERFORMANCE_STATUSES).openapi({
    description:
      "`cancelled` cancels the performance but leaves its orders as they are (`POST /performances/{id}/cancel` cancels those too); `scheduled` restores it.",
  }),
};
const CreatePerformanceSchema = z
  .object(performanceFields)
  .omit({ status: true })
  .partial()
  .required({ startsAt: true })
  .openapi("CreatePerformance");
const PerformancePatchSchema = z
  .object({
    ...performanceFields,
    tellBuyers: z.boolean().openapi({
      description: "Mail the buyers the old and new details and a link to their tickets, when the start or the venue changes.",
    }),
  })
  .partial()
  .openapi("PerformancePatch");

// publish_blocked: one entry per problem, `path` = the problem code, `message` = the performance id (if any).

const performanceJson = (p: Performance) => ({
  ...p,
  startsAt: iso(p.startsAt),
  endsAt: iso(p.endsAt),
  doorsOpenAt: iso(p.doorsOpenAt),
});
const eventJson = (e: EventDetail) => ({
  ...e,
  publishedAt: iso(e.publishedAt),
  performances: e.performances.map(performanceJson),
  ticketTypes: e.ticketTypes.map(ticketTypeJson),
});
const date = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : new Date(v));

/** What creating or changing an event or a performance can refuse with. */
const WRITE_ERRORS = [
  "invalid_request",
  "season_invalid",
  "venue_invalid",
  "seating_plan_invalid",
  "seating_plan_other_venue",
  "performance_times",
  "description_invalid",
  "image_invalid",
  "slug_taken",
  "event_not_draft",
  "performance_exists",
  "seating_plan_frozen",
  "performance_places_sold",
  "performance_in_pass",
  "capacity_below_taken",
  "capacity_with_plan",
  "capacity_required",
  "seating_plan_not_ready",
] as const;

const listRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "get",
  path: "/events",
  summary: "Events",
  query: z.object({
    season: z
      .union([z.uuid(), z.literal("none")])
      .optional()
      .openapi({ description: "Only this season's events; `none` = without season." }),
  }),
  ok: [200, "Newest first", z.object({ events: z.array(EventSummarySchema) })],
});

const getRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "get",
  path: "/events/{id}",
  summary: "One event with its performances",
  params: IdParams,
  ok: [200, "The event", EventSchema],
  errors: ["event_not_found"],
});

const createEventRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "post",
  path: "/events",
  summary: "Create an event (draft)",
  description: "The slug is made from the title in the organization's default language.",
  body: CreateEventSchema,
  ok: [201, "Created", EventSchema],
  errors: WRITE_ERRORS,
});

const patchEventRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "patch",
  path: "/events/{id}",
  summary: "Change an event",
  params: IdParams,
  body: EventPatchSchema,
  ok: [200, "Saved", EventSchema],
  errors: [...WRITE_ERRORS, "event_not_found"],
});

const slugCheckRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "get",
  path: "/events/{id}/slug-check",
  summary: "Whether the event can take a slug",
  description: "Not when another event uses it or used it before; the event's own earlier slugs are free to take back.",
  params: IdParams,
  query: z.object({ slug: SlugSchema }),
  ok: [200, "The answer now; saving checks again", z.object({ available: z.boolean() })],
  errors: ["event_not_found"],
});

const deleteEventRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "delete",
  path: "/events/{id}",
  summary: "Delete a draft event",
  params: IdParams,
  ok: [204, "Deleted"],
  errors: ["event_not_found", "event_not_draft", "event_has_orders"],
});

const duplicateRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "post",
  path: "/events/{id}/duplicate",
  summary: "Duplicate an event",
  description: "A new draft with the same texts, image and settings; without performances and season.",
  params: IdParams,
  ok: [201, "The copy", EventSchema],
  errors: ["event_not_found"],
});

const createPerformanceRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "post",
  path: "/events/{id}/performances",
  summary: "Add a performance",
  params: IdParams,
  body: CreatePerformanceSchema,
  ok: [201, "Created", PerformanceSchema],
  errors: [...WRITE_ERRORS, "event_not_found"],
});

const day = z.iso.date().refine(isPlausibleDate, "Not between 2000 and 2100");
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const createSlotsRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "post",
  path: "/events/{id}/time-slots",
  summary: "Add time slots",
  description: `Makes performances that follow each other from \`from\` to \`until\`, the same on every day; at most ${MAX_TIME_SLOTS} at a time. All or none.`,
  params: IdParams,
  body: z
    .object({
      day: day.openapi({ example: "2027-07-01" }),
      lastDay: day.openapi({ example: "2027-07-04" }),
      from: clock.openapi({ example: "10:00", description: "On the organization's clocks." }),
      until: clock.openapi({ example: "17:00", description: "When the last slot ends; `00:00` = midnight." }),
      minutes: z
        .number()
        .int()
        .min(5)
        .max(24 * 60),
      capacity: performanceFields.capacity.default(null),
      venueId: z.uuid().nullable().default(null),
    })
    .openapi("CreateTimeSlots"),
  ok: [201, "Created", z.object({ performances: z.array(PerformanceSchema) })],
  errors: ["invalid_request", "event_not_found", "time_slots_invalid", "venue_invalid", "performance_exists"],
});

const patchPerformanceRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "patch",
  path: "/performances/{id}",
  summary: "Change a performance",
  description: "While the event is a draft, the slug follows a new start time.",
  params: IdParams,
  body: PerformancePatchSchema,
  ok: [200, "Saved", PerformanceSchema],
  errors: [...WRITE_ERRORS, "performance_not_found"],
});

const deletePerformanceRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "delete",
  path: "/performances/{id}",
  summary: "Delete a performance of a draft event",
  params: IdParams,
  ok: [204, "Deleted"],
  errors: ["performance_not_found", "event_not_draft", "event_has_orders"],
});

const PublishItem = (codes: readonly [string, ...string[]]) => z.object({ code: z.enum(codes), performanceId: z.uuid().optional() });

const PublishCheckSchema = z
  .object({
    problems: z.array(PublishItem(PUBLISH_PROBLEMS)).openapi({ description: "Publishing is refused while there are any." }),
    warnings: z
      .array(
        PublishItem(PUBLISH_WARNINGS).extend({
          zoneKey: z.string().optional().openapi({ description: "For `zone_not_for_sale`: the zone (see the event's `zones`)." }),
        }),
      )
      .openapi({ description: "Worth a look; publishing is allowed." }),
  })
  .openapi("PublishCheck");

const publishCheckRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "get",
  path: "/events/{id}/publish-check",
  summary: "Checklist before publishing",
  params: IdParams,
  ok: [200, "Problems and warnings", PublishCheckSchema],
  errors: ["event_not_found"],
});

const statusRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "post",
  path: "/events/{id}/status",
  summary: "Publish, close, unpublish, archive or restore",
  description:
    "Allowed: draft → published; published → closed, draft, archived; closed → published, draft, archived; " +
    "archived → closed. Publishing runs the checklist; with problems the answer is 409 `publish_blocked` " +
    "with one `errors` entry per problem (`path` = code, `message` = performance id).",
  params: IdParams,
  body: z.object({ status: z.enum(EVENT_STATUSES) }).openapi("EventStatusChange"),
  ok: [200, "Changed", EventSchema],
  errors: ["event_not_found", "status_transition_invalid", "publish_blocked", "event_has_orders"],
});

export const eventsRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(listRoute, async (c) => {
    const { season } = c.req.valid("query");
    const list = await listEvents(season === undefined ? {} : { seasonId: season === "none" ? null : season });
    return c.json({ events: list.map((e) => ({ ...e, firstStartsAt: iso(e.firstStartsAt), lastStartsAt: iso(e.lastStartsAt) })) }, 200);
  })
  .openapi(getRoute, async (c) => {
    const found = await getEvent(c.req.valid("param").id);
    if (!found) throw new DomainError("event_not_found");
    return c.json(eventJson(found), 200);
  })
  .openapi(createEventRoute, async (c) => c.json(eventJson(await createEvent(c.req.valid("json"), actorOf(c))), 201))
  .openapi(patchEventRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(eventJson(await updateEvent(id, c.req.valid("json"), actorOf(c))), 200);
  })
  .openapi(slugCheckRoute, async (c) => c.json({ available: await slugAvailable(c.req.valid("param").id, c.req.valid("query").slug) }, 200))
  .openapi(deleteEventRoute, async (c) => {
    await deleteEvent(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  })
  .openapi(duplicateRoute, async (c) => c.json(eventJson(await duplicateEvent(c.req.valid("param").id, actorOf(c))), 201))
  .openapi(createPerformanceRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const created = await createPerformance(
      id,
      { ...body, startsAt: new Date(body.startsAt), endsAt: date(body.endsAt), doorsOpenAt: date(body.doorsOpenAt) },
      actorOf(c),
    );
    return c.json(performanceJson(created), 201);
  })
  .openapi(createSlotsRoute, async (c) => {
    const created = await createTimeSlots(c.req.valid("param").id, c.req.valid("json"), actorOf(c));
    return c.json({ performances: created.map(performanceJson) }, 201);
  })
  .openapi(patchPerformanceRoute, async (c) => {
    const { id } = c.req.valid("param");
    const { tellBuyers, ...body } = c.req.valid("json");
    const updated = await (tellBuyers ? movePerformance : updatePerformance)(
      id,
      { ...body, startsAt: date(body.startsAt) ?? undefined, endsAt: date(body.endsAt), doorsOpenAt: date(body.doorsOpenAt) },
      actorOf(c),
    );
    return c.json(performanceJson(updated), 200);
  })
  .openapi(publishCheckRoute, async (c) => c.json(await getPublishCheck(c.req.valid("param").id), 200))
  .openapi(statusRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(eventJson(await changeEventStatus(id, c.req.valid("json").status, actorOf(c))), 200);
  })
  .openapi(deletePerformanceRoute, async (c) => {
    await deletePerformance(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  });
