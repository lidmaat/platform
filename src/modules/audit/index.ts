import { and, count, desc, eq, gte, isNotNull, like, lt, sql } from "drizzle-orm";
import { DEFAULT_TIMEZONE } from "@/core/locale";
// basics, not the barrel: the organization settings record changes in the audit trail.
import { getRegional } from "@/modules/organization/basics";
import { type Actor, type AuditAction, type AuditChanges, type AuditGroup, diffChanges, IP_RETENTION_DAYS } from "@/core/audit";
import { nextDay, startOfDay } from "@/core/time";
import { type Db, db, one, type Tx } from "@/db";
import { auditLog } from "@/db/schema";

// The audit trail (design doc 03 §audit_log). Features call recordAudit() inside the transaction
// that makes the change: if the change rolls back, so does its row.

export type AuditEntry = {
  action: AuditAction;
  entityType: string;
  entityId?: string | null;
  /** How to show the entity later, e.g. an email address (it may change or disappear). */
  entityLabel?: string | null;
  changes?: AuditChanges;
};

export async function recordAudit(tx: Tx | Db, actor: Actor, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLog).values({
    actorType: actor.type,
    actorUserId: actor.userId,
    actorName: actor.name,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    entityLabel: entry.entityLabel ?? null,
    changes: entry.changes ?? {},
    ip: actor.ip,
  });
}

/**
 * Records that an entity was created (only `after`), changed (both: only what differs, and
 * nothing at all when nothing does) or deleted (only `before`: every field shown as removed).
 * `extra` adds changes the plain comparison cannot make, e.g. a summary of a long text.
 */
export async function recordChange(
  tx: Tx | Db,
  actor: Actor,
  change: {
    action: AuditAction;
    entity: { type: string; id?: string | null; label?: string | null };
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    extra?: AuditChanges;
  },
): Promise<void> {
  const { before, after } = change;
  const removed = before && !after ? Object.fromEntries(Object.keys(before).map((key) => [key, null])) : undefined;
  const changes = { ...diffChanges(before ?? {}, after ?? removed ?? {}), ...change.extra };
  if (before && (after || removed) && Object.keys(changes).length === 0) return;
  await recordAudit(tx, actor, {
    action: change.action,
    entityType: change.entity.type,
    entityId: change.entity.id,
    entityLabel: change.entity.label,
    changes,
  });
}

/** For background jobs and anything no person did. */
export const SYSTEM_ACTOR: Actor = { type: "system", userId: null, name: null, ip: null };

export type AuditEvent = {
  id: string;
  at: Date;
  actorType: Actor["type"];
  actorUserId: string | null;
  actorName: string | null;
  action: AuditAction;
  entityType: string;
  entityId: string | null;
  entityLabel: string | null;
  changes: AuditChanges;
  ip: string | null;
};

export type AuditFilter = {
  actorUserId?: string;
  group?: AuditGroup;
  /** From this day (YYYY-MM-DD, in the organization's time zone). */
  fromDay?: string;
  /** Up to and including this day. */
  untilDay?: string;
};

export const AUDIT_PAGE_SIZE = 50;

/** Newest first, one page at a time. */
export async function listAuditEvents(filter: AuditFilter, page = 1): Promise<{ events: AuditEvent[]; total: number; pageSize: number }> {
  const timezone = filter.fromDay || filter.untilDay ? (await getRegional()).timezone : DEFAULT_TIMEZONE;
  const where = and(
    filter.actorUserId ? eq(auditLog.actorUserId, filter.actorUserId) : undefined,
    filter.group ? like(auditLog.action, `${filter.group}.%`) : undefined,
    filter.fromDay ? gte(auditLog.createdAt, startOfDay(filter.fromDay, timezone)) : undefined,
    filter.untilDay ? lt(auditLog.createdAt, startOfDay(nextDay(filter.untilDay), timezone)) : undefined,
  );
  const [rows, totals] = await Promise.all([
    db()
      .select()
      .from(auditLog)
      .where(where)
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(AUDIT_PAGE_SIZE)
      .offset((Math.max(1, page) - 1) * AUDIT_PAGE_SIZE),
    db().select({ total: count() }).from(auditLog).where(where),
  ]);
  return {
    total: one(totals).total,
    pageSize: AUDIT_PAGE_SIZE,
    events: rows.map((r) => ({
      id: r.id,
      at: r.createdAt,
      actorType: r.actorType,
      actorUserId: r.actorUserId,
      actorName: r.actorName,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      entityLabel: r.entityLabel,
      changes: r.changes,
      ip: r.ip,
    })),
  };
}

/** Everyone who appears as the actor, for the filter. */
export async function listAuditActors(): Promise<{ userId: string; name: string }[]> {
  const rows = await db()
    .selectDistinctOn([auditLog.actorUserId], { userId: auditLog.actorUserId, name: auditLog.actorName })
    .from(auditLog)
    .where(isNotNull(auditLog.actorUserId))
    .orderBy(auditLog.actorUserId, desc(auditLog.createdAt));
  return rows.map((r) => ({ userId: r.userId!, name: r.name ?? "?" })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Clears IP addresses older than IP_RETENTION_DAYS. Returns how many rows. */
export async function clearOldAuditIps(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - IP_RETENTION_DAYS * 24 * 3600_000);
  const cleared = await db()
    .update(auditLog)
    .set({ ip: sql`null` })
    .where(and(isNotNull(auditLog.ip), lt(auditLog.createdAt, cutoff)))
    .returning({ id: auditLog.id });
  return cleared.length;
}
export { requestIp, userActor } from "./actor";
