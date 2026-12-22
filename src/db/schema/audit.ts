import { index, inet, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { ACTOR_TYPES, type AuditAction, type AuditChanges } from "@/core/audit";
import { user } from "./auth";
import { id } from "./columns";

export const auditActorType = pgEnum("audit_actor_type", ACTOR_TYPES);

// Who changed what, when (design doc 03 §audit_log). Append-only: a trigger (migration
// 0006_audit_log_append_only) refuses UPDATE and DELETE, except clearing `ip` and
// unlinking a deleted account. `actor_name` and `entity_label` are snapshots for reading.
export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    actorType: auditActorType("actor_type").notNull(),
    actorUserId: uuid("actor_user_id").references(() => user.id, { onDelete: "set null" }),
    actorName: text("actor_name"),
    action: text("action").$type<AuditAction>().notNull(),
    entityType: text("entity_type").notNull(),
    // Text: not every entity has a uuid (the organization row's key is `true`).
    entityId: text("entity_id"),
    entityLabel: text("entity_label"),
    changes: jsonb("changes").$type<AuditChanges>().notNull().default({}),
    ip: inet("ip"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("audit_log_created_at_idx").on(t.createdAt),
    index("audit_log_actor_idx").on(t.actorUserId, t.createdAt),
    index("audit_log_entity_idx").on(t.entityType, t.entityId),
  ],
);
