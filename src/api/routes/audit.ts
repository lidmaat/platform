import { OpenAPIHono, z } from "@hono/zod-openapi";
import { listAuditEvents } from "@/modules/audit";
import { ACTOR_TYPES, AUDIT_ACTIONS, AUDIT_GROUPS } from "@/core/audit";
import { can } from "@/core/security/permissions";
import { DaySchema, defineRoute, iso } from "../kit";
import type { StaffEnv } from "../middleware";

// The audit trail, read only (design doc 03 §audit_log). Admins and the board (audit.view); IP
// addresses only with audit.ips.

const AuditEventSchema = z
  .object({
    id: z.uuid(),
    at: z.iso.datetime(),
    actorType: z.enum(ACTOR_TYPES),
    actorUserId: z.uuid().nullable().openapi({ description: "Null when the account no longer exists." }),
    actorName: z.string().nullable().openapi({ description: "Name at the time." }),
    action: z.enum(AUDIT_ACTIONS),
    entityType: z.string().openapi({ example: "user" }),
    entityId: z.string().nullable(),
    entityLabel: z.string().nullable().openapi({ description: "E.g. the email address, as it was.", example: "jan@deplanken.be" }),
    changes: z
      .record(z.string(), z.object({ from: z.unknown().optional(), to: z.unknown().optional() }))
      .openapi({ description: "Per field the value before and after. Secrets show as [redacted]." }),
    ip: z.string().nullable().openapi({ description: "Only with permission audit.ips (admins); cleared after 90 days." }),
  })
  .openapi("AuditEvent");

const QuerySchema = z.object({
  actor: z.uuid().optional().openapi({ description: "Only what this account did." }),
  group: z.enum(AUDIT_GROUPS).optional().openapi({ description: "Only actions of this kind." }),
  from: DaySchema.optional().openapi({ description: "From this day, in the organization's time zone.", example: "2026-11-01" }),
  until: DaySchema.optional().openapi({ description: "Up to and including this day." }),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

const listRoute = defineRoute({
  perm: "audit.view",
  tag: "Audit",
  method: "get",
  path: "/audit",
  summary: "Audit trail",
  description: "Newest first, 50 per page.",
  query: QuerySchema,
  ok: [
    200,
    "One page",
    z.object({
      events: z.array(AuditEventSchema),
      total: z.number().int(),
      page: z.number().int(),
      pageSize: z.number().int(),
    }),
  ],
  errors: ["invalid_request"],
});

export const auditRoutes = new OpenAPIHono<StaffEnv>().openapi(listRoute, async (c) => {
  const q = c.req.valid("query");
  const { events, total, pageSize } = await listAuditEvents(
    { actorUserId: q.actor, group: q.group, fromDay: q.from, untilDay: q.until },
    q.page,
  );
  // Personal data: the board sees what happened, not from which address.
  const ips = can(c.get("staff").role, "audit.ips");
  return c.json({ events: events.map((e) => ({ ...e, ip: ips ? e.ip : null, at: iso(e.at) })), total, page: q.page, pageSize }, 200);
});
