import { OpenAPIHono, z } from "@hono/zod-openapi";
import { AVAILABILITIES } from "@/core/availability";
import { DomainError } from "@/core/errors";
import { SLUG } from "@/core/text";
import { seatStateSnapshot } from "@/modules/events";
import { KEY } from "@/seating/layout";
import { defineRoute } from "../kit";
import { PUBLIC_LIMITS, limitPerIp } from "../middleware";

// What buyers may read about performances without a login (design doc 05 §3).

const PerformanceParams = z.object({
  eventSlug: z
    .string()
    .regex(SLUG)
    .openapi({ param: { name: "eventSlug", in: "path" }, example: "peter-pan" }),
  performanceSlug: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}-\d{4}$/)
    .openapi({ param: { name: "performanceSlug", in: "path" }, example: "2027-03-14-2000" }),
});

const seatStateRoute = defineRoute({
  auth: "public",
  limit: limitPerIp("seat-state", PUBLIC_LIMITS.cartRead),
  tag: "Events",
  method: "get",
  path: "/events/{eventSlug}/performances/{performanceSlug}/seat-state",
  summary: "Which seats are not free",
  description:
    "The seats of a performance that are held in a basket, sold or blocked (by seat key), and how the performance stands. " +
    "Read it after connecting to the live updates (`GET /realtime/stream?room=performance:<event>/<performance>`, event `ready`); " +
    "the messages after that carry only the changes. A basket whose time is over counts as free here.",
  params: PerformanceParams,
  ok: [
    200,
    "The seats that are not free",
    z
      .object({
        unavailable: z.record(z.string().regex(KEY), z.enum(["held", "sold", "blocked"])),
        availability: z.enum(AVAILABILITIES),
        freePlaces: z
          .number()
          .int()
          .nullable()
          .openapi({ description: "Places without a seat still to be had; `null` at a performance with a seating plan." }),
      })
      .openapi("SeatState"),
  ],
  errors: ["performance_not_found"],
});

export const publicRoutes = new OpenAPIHono().openapi(seatStateRoute, async (c) => {
  const { eventSlug, performanceSlug } = c.req.valid("param");
  const snapshot = await seatStateSnapshot(eventSlug, performanceSlug);
  if (!snapshot) throw new DomainError("performance_not_found");
  return c.json(snapshot, 200);
});
