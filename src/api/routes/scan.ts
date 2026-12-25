import { OpenAPIHono, z } from "@hono/zod-openapi";
import { PASS_SCANS } from "@/core/events";
import { TICKET_STATUSES } from "@/core/orders";
import { listScannablePerformances, scanQr, searchScanTickets, type ScanOutcome } from "@/modules/orders";
import { defineRoute, IdParams, iso, LocalizedTextSchema, orNull } from "../kit";
import { limitPerStaff, type StaffEnv } from "../middleware";
import { SeatSchema } from "./order-schemas";

// The scanner's API (design doc 12 M5.2): the performances to scan for, one scan, and the manual search
// at the door. All of it needs `tickets.scan`; the scan itself is rate-limited per staff member.

const CountsSchema = z.object({
  valid: z.number().int().openapi({ description: "Valid tickets of the performance." }),
  checkedIn: z.number().int().openapi({ description: "How many of them are in already." }),
});

const ScannedTicketSchema = z.object({
  ticketId: z.uuid(),
  orderNumber: z.string(),
  attendeeName: z.string(),
  ticketTypeName: LocalizedTextSchema,
  seat: SeatSchema,
  passScan: z
    .enum(PASS_SCANS)
    .nullable()
    .openapi({ description: "A pass, and how often it goes in; null for a ticket for one performance." }),
  visits: orNull(z.object({ total: z.number().int(), left: z.number().int() })).openapi({
    description: "A card for a number of visits: how many are left after this scan.",
  }),
});

const ScannedExtraSchema = z.object({
  itemId: z.uuid(),
  orderNumber: z.string(),
  buyerName: z.string(),
  name: LocalizedTextSchema,
});

const ScanResultSchema = z
  .discriminatedUnion("result", [
    z.object({ result: z.literal("invalid").openapi({ description: "Not a signed ticket (or an unknown code): not stored." }) }),
    z.object({ result: z.literal("ok"), ticket: ScannedTicketSchema, counts: CountsSchema, checkedInAt: z.iso.datetime() }),
    z.object({
      result: z.literal("duplicate"),
      ticket: ScannedTicketSchema,
      counts: CountsSchema,
      firstCheckedIn: z.object({
        at: z.iso.datetime(),
        by: orNull(z.string()).openapi({ description: "The staff member of the first scan; null once their account is gone." }),
      }),
    }),
    z.object({
      result: z.literal("reentry"),
      ticket: ScannedTicketSchema,
      counts: CountsSchema,
      firstCheckedIn: z.object({ at: z.iso.datetime(), by: orNull(z.string()) }),
    }),
    z.object({
      result: z.literal("wrong_performance"),
      ticket: ScannedTicketSchema,
      counts: CountsSchema,
      performance: z
        .object({ id: z.uuid(), startsAt: z.iso.datetime(), eventTitle: LocalizedTextSchema })
        .openapi({ description: "The performance the ticket is actually for." }),
    }),
    z.object({
      result: z.literal("outside_hours"),
      ticket: ScannedTicketSchema,
      counts: CountsSchema,
      entry: z
        .object({ from: z.iso.datetime().nullable(), until: z.iso.datetime().nullable() })
        .openapi({ description: "When this ticket type gives entry on this date; null = no limit on that side." }),
    }),
    z.object({ result: z.literal("cancelled"), ticket: ScannedTicketSchema, counts: CountsSchema, ticketStatus: z.enum(TICKET_STATUSES) }),
    z.object({ result: z.literal("no_visits_left"), ticket: ScannedTicketSchema, counts: CountsSchema }),
    z.object({ result: z.literal("extra_ok"), extra: ScannedExtraSchema, handedOutAt: z.iso.datetime() }),
    z.object({
      result: z.literal("extra_duplicate"),
      extra: ScannedExtraSchema,
      handedOut: z.object({ at: z.iso.datetime(), by: orNull(z.string()) }),
    }),
    z.object({ result: z.literal("extra_cancelled"), extra: ScannedExtraSchema }),
    z.object({ result: z.literal("extra_other_event"), extra: ScannedExtraSchema, eventTitle: LocalizedTextSchema }),
  ])
  .openapi("ScanResult");

/** A scan outcome as the API shows it: dates as ISO strings. */
const scanJson = (o: ScanOutcome) => {
  switch (o.result) {
    case "invalid":
      return { result: "invalid" as const };
    case "ok":
      return { result: "ok" as const, ticket: o.ticket, counts: o.counts, checkedInAt: iso(o.checkedInAt) };
    case "duplicate":
    case "reentry":
      return {
        result: o.result,
        ticket: o.ticket,
        counts: o.counts,
        firstCheckedIn: { at: iso(o.firstCheckedIn.at), by: o.firstCheckedIn.by },
      };
    case "wrong_performance":
      return {
        result: "wrong_performance" as const,
        ticket: o.ticket,
        counts: o.counts,
        performance: { id: o.performance.id, startsAt: iso(o.performance.startsAt), eventTitle: o.performance.eventTitle },
      };
    case "outside_hours":
      return {
        result: "outside_hours" as const,
        ticket: o.ticket,
        counts: o.counts,
        entry: { from: o.entry.from && iso(o.entry.from), until: o.entry.until && iso(o.entry.until) },
      };
    case "cancelled":
      return { result: "cancelled" as const, ticket: o.ticket, counts: o.counts, ticketStatus: o.ticketStatus };
    case "no_visits_left":
      return { result: "no_visits_left" as const, ticket: o.ticket, counts: o.counts };
    case "extra_ok":
      return { result: "extra_ok" as const, extra: o.extra, handedOutAt: iso(o.handedOutAt) };
    case "extra_duplicate":
      return { result: "extra_duplicate" as const, extra: o.extra, handedOut: { at: iso(o.handedOut.at), by: o.handedOut.by } };
    case "extra_cancelled":
    case "extra_other_event":
      return o;
  }
};

const performancesRoute = defineRoute({
  perm: "tickets.scan",
  tag: "Scan",
  method: "get",
  path: "/scan/performances",
  summary: "The performances to scan for",
  description:
    "Events that are live around now (until six hours after the start or their end when that is later, like the box office), soonest first, with how many valid tickets each has and how many of them are in.",
  ok: [
    200,
    "The performances",
    z
      .array(
        z.object({
          id: z.uuid(),
          eventId: z.uuid(),
          eventTitle: LocalizedTextSchema,
          eventSlug: z.string(),
          slug: z.string(),
          startsAt: z.iso.datetime(),
          venueName: orNull(z.string()),
          slots: orNull(z.number().int()).openapi({
            description:
              "How many time slots this day has: they are scanned together, under the first one. Null for an ordinary performance.",
          }),
          counts: CountsSchema,
        }),
      )
      .openapi("ScanPerformance"),
  ],
});

const scanRoute = defineRoute({
  perm: "tickets.scan",
  tag: "Scan",
  method: "post",
  path: "/scan",
  summary: "Scan one ticket",
  description:
    "One scan: the signed QR text (`qr`) or a typed `code`, for the chosen performance, at the device's time (`scannedAt`). " +
    "The answer is the result: `ok` (first scan), `duplicate`, `reentry` (in already, and its ticket type may come back in), `wrong_performance`, `outside_hours` (the ticket type gives no entry now, or its time slot has not begun), `no_visits_left` (a card whose visits are all used), `cancelled`, or `invalid` (not a signed ticket; not stored). " +
    "Every result except `invalid` is recorded in `check_in`. The code of an extra hands it out, once: `extra_ok`, `extra_duplicate`, " +
    "`extra_cancelled` or `extra_other_event`.",
  limit: limitPerStaff("scan"),
  body: z
    .object({
      qr: z.string().max(2000).optional().openapi({ description: "The full text of the scanned QR code: `v1.<code>.<signature>`." }),
      code: z.string().trim().max(100).optional().openapi({ description: "A typed ticket code (manual search); trusted as-is." }),
      performanceId: z.uuid(),
      scannedAt: z.iso.datetime({ offset: true }).openapi({
        description:
          "The clock of the scanning device. Kept when it is believable (at most 2 minutes ahead of the server, at most a day ago); otherwise the server's time is recorded.",
        example: "2027-03-14T19:45:00+01:00",
      }),
    })
    .refine((b) => b.qr !== undefined || b.code !== undefined, { message: "Give `qr` or `code`." }),
  ok: [200, "The result of the scan", ScanResultSchema],
  errors: ["invalid_request", "performance_not_found"],
});

const searchRoute = defineRoute({
  perm: "tickets.scan",
  tag: "Scan",
  method: "get",
  path: "/scan/performances/{id}/search",
  summary: "Search the tickets of a performance",
  description:
    "The manual lookup at the door: part of the attendee's name, the order number or the ticket code (case-insensitive). The extras of those buyers come after the tickets.",
  params: IdParams,
  query: z.object({ q: z.string().trim().min(1).max(100) }),
  ok: [
    200,
    "The matching tickets",
    z
      .array(
        z.object({
          ticketId: z.uuid(),
          code: z.string().openapi({ description: "Send this back as `code` in POST /scan to scan the ticket." }),
          orderNumber: z.string(),
          attendeeName: z.string(),
          ticketTypeName: LocalizedTextSchema,
          seat: SeatSchema,
          status: z.enum(TICKET_STATUSES),
          checkedInAt: orNull(z.iso.datetime()).openapi({ description: "For an extra: when it was handed out." }),
          isExtra: z.boolean(),
        }),
      )
      .openapi("ScanSearchHit"),
  ],
  errors: ["invalid_request", "performance_not_found"],
});

export const scanRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(performancesRoute, async (c) => {
    const performances = await listScannablePerformances();
    return c.json(
      performances.map((p) => ({ ...p, startsAt: iso(p.startsAt) })),
      200,
    );
  })
  .openapi(scanRoute, async (c) => {
    const body = c.req.valid("json");
    const outcome = await scanQr({
      qr: body.qr,
      code: body.code,
      userId: c.get("staff").user.id,
      scannedAt: new Date(body.scannedAt),
      performanceId: body.performanceId,
    });
    return c.json(scanJson(outcome), 200);
  })
  .openapi(searchRoute, async (c) => {
    const { id } = c.req.valid("param");
    const { q } = c.req.valid("query");
    const hits = await searchScanTickets(id, q);
    return c.json(
      hits.map((h) => ({ ...h, checkedInAt: iso(h.checkedInAt) })),
      200,
    );
  });
