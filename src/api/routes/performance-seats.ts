import { DomainError } from "@/core/errors";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import { SEAT_STATUSES } from "@/core/events";
import { IdParams, LayoutDoc, actorOf, defineRoute } from "../kit";
import { type StaffEnv } from "../middleware";
import { MAX_BLOCK_REASON, blockSeats, getPerformanceSeats, renewSeating, unblockSeats } from "@/modules/events";
import { KEY } from "@/seating/layout";

// The seats of one performance with a seating plan: their status, blocking
// seats, and renewing the frozen copy of the plan. Needs events.manage.

const SeatsSchema = z
  .object({
    performanceId: z.uuid(),
    eventId: z.uuid(),
    seatingPlanId: z.uuid(),
    planName: z.string(),
    layout: LayoutDoc.openapi({ description: "The frozen copy once published, else the plan as it is now." }),
    frozen: z.boolean().openapi({ description: "The event was published: the seats below exist and can be blocked." }),
    outdated: z.boolean().openapi({ description: "The plan was saved since it was frozen; renewing takes the newer plan." }),
    seats: z.array(z.object({ key: z.string(), status: z.enum(SEAT_STATUSES), blockReason: z.string().nullable() })),
  })
  .openapi("PerformanceSeats");

const SeatKeys = z.array(z.string().regex(KEY)).min(1).max(5000);
const ChangedSchema = z
  .object({
    changed: z.number().int(),
    skipped: z.number().int().openapi({ description: "Seats left as they were (in a basket, sold, or unknown)." }),
    singles: z.number().int().openapi({ description: "Blocking only: free seats left alone by it. A warning, not a refusal." }),
  })
  .openapi("SeatsChanged");

const seatsRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "get",
  path: "/performances/{id}/seats",
  summary: "The seats of a performance and their status",
  params: IdParams,
  ok: [200, "The seats", SeatsSchema],
  errors: ["performance_not_found"],
});

const blockRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "post",
  path: "/performances/{id}/seats/block",
  summary: "Block seats",
  description: "Free seats become not for sale (camera, technique, guests). Seats in a basket or sold are skipped.",
  params: IdParams,
  body: z.object({ seatKeys: SeatKeys, reason: z.string().trim().max(MAX_BLOCK_REASON).nullable().default(null) }).openapi("BlockSeats"),
  ok: [200, "Blocked", ChangedSchema],
  errors: ["performance_not_found", "seating_not_frozen"],
});

const unblockRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "post",
  path: "/performances/{id}/seats/unblock",
  summary: "Release blocked seats",
  params: IdParams,
  body: z.object({ seatKeys: SeatKeys }).openapi("UnblockSeats"),
  ok: [200, "Free again", ChangedSchema],
  errors: ["performance_not_found", "seating_not_frozen"],
});

const renewRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "post",
  path: "/performances/{id}/seats/renew",
  summary: "Renew the seating plan",
  description:
    "Takes the plan as it is now (a new frozen copy) while no seat is in a basket or sold. Blocked seats stay blocked " +
    "where the seat still exists; `droppedBlocks` were on seats the plan no longer has.",
  params: IdParams,
  ok: [200, "Renewed", z.object({ droppedBlocks: z.number().int() }).openapi("SeatingRenewed")],
  errors: ["performance_not_found", "seating_not_frozen", "seats_taken", "seating_plan_not_ready"],
});

export const performanceSeatsRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(seatsRoute, async (c) => {
    const found = await getPerformanceSeats(c.req.valid("param").id);
    if (!found) throw new DomainError("performance_not_found");
    return c.json(found, 200);
  })
  .openapi(blockRoute, async (c) => {
    const { seatKeys, reason } = c.req.valid("json");
    return c.json(await blockSeats(c.req.valid("param").id, seatKeys, reason || null, actorOf(c)), 200);
  })
  .openapi(unblockRoute, async (c) => c.json(await unblockSeats(c.req.valid("param").id, c.req.valid("json").seatKeys, actorOf(c)), 200))
  .openapi(renewRoute, async (c) => c.json(await renewSeating(c.req.valid("param").id, actorOf(c)), 200));
