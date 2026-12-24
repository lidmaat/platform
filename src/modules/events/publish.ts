import { eq } from "drizzle-orm";
import { canTransition, checkPublish, type EventStatus, type PublishCheck } from "@/core/events";
import { isEmptyRichText } from "@/core/rich-text";
import { db, one, type Reader } from "@/db";
import { event, performance } from "@/db/schema";
import { freezePerformances, outdatedVersions, plansReady } from "./seating";
import { DomainError } from "@/core/errors";
import { recordAudit } from "@/modules/audit";
import { type Actor } from "@/core/audit";
import { lockEvent } from "./locks";
import { defaultProvider } from "@/modules/payments/registry";
import { type EventDetail, getEvent, refuseWithOrders, detail, eventLabel } from "./events";

// Publishing and other status changes of an event; the rules are in src/core/events/publish.ts. The
// checklist is run again inside the transaction, which also freezes the seating plans.

function publishInput(
  e: EventDetail,
  ready: ReadonlyMap<string, boolean>,
  outdated: ReadonlySet<string>,
  hasPaymentMethod: boolean,
): Parameters<typeof checkPublish>[0] {
  return {
    performances: e.performances.map((p) => ({
      ...p,
      seatingPlanReady: !p.seatingPlanId || !!p.seatingPlanVersionId || ready.get(p.seatingPlanId) === true,
      seatingPlanOutdated: !!p.seatingPlanVersionId && outdated.has(p.seatingPlanVersionId),
    })),
    ticketTypes: e.ticketTypes,
    zones: e.zones,
    hasDescription: Object.values(e.description).some((doc) => !isEmptyRichText(doc)),
    hasImage: !!e.image,
    hasSeason: !!e.seasonId,
    hasPaymentMethod,
  };
}

/** The checklist for this event, read with `q` (the transaction when publishing). */
async function publishCheckOf(e: EventDetail, q: Reader, now: Date): Promise<PublishCheck> {
  const planIds = e.performances.flatMap((p) => (p.seatingPlanId && !p.seatingPlanVersionId ? [p.seatingPlanId] : []));
  const versionIds = e.performances.flatMap((p) => (p.seatingPlanVersionId ? [p.seatingPlanVersionId] : []));
  const ready = await plansReady(q, planIds);
  const outdated = await outdatedVersions(q, versionIds);
  const provider = await defaultProvider(q);
  return checkPublish(publishInput(e, ready, outdated, provider !== null), now);
}

/** What stands in the way of publishing (problems) and what is worth a look (warnings). */
export async function getPublishCheck(id: string, now = new Date()): Promise<PublishCheck> {
  const found = await getEvent(id);
  if (!found) throw new DomainError("event_not_found");
  return publishCheckOf(found, db(), now);
}

/**
 * Moves an event to another status (src/core/events/publish.ts). Publishing runs the checklist
 * again, inside the transaction, so nothing changed in between.
 */
export async function changeEventStatus(id: string, to: EventStatus, actor: Actor, now = new Date()): Promise<EventDetail> {
  const row = await db().transaction(async (tx) => {
    const current = await lockEvent(tx, id);
    if (!canTransition(current.status, to)) throw new DomainError("status_transition_invalid");
    // A draft is hidden from buyers and the scanner, and its dates can be removed: not once anyone ordered.
    if (to === "draft") await refuseWithOrders(tx, id);
    if (to === "published") {
      // Every change to performances and ticket types locks this event row first, so the
      // check still holds when we commit.
      const found = await detail(current, tx);
      const { problems } = await publishCheckOf(found, tx, now);
      if (problems.length)
        throw new DomainError(
          "publish_blocked",
          problems.map((p) => ({ path: p.code, message: p.performanceId ?? "" })),
        );
      // Freeze the seating plans: from now on, editing a plan does not change this event.
      const rows = await tx.select().from(performance).where(eq(performance.eventId, id));
      const notReady = await freezePerformances(tx, rows, actor);
      if (notReady.length)
        throw new DomainError(
          "publish_blocked",
          notReady.map((performanceId) => ({ path: "seating_plan_not_ready", message: performanceId })),
        );
    }
    const updated = one(
      await tx
        .update(event)
        .set({ status: to, ...(to === "published" && !current.publishedAt ? { publishedAt: now } : {}) })
        .where(eq(event.id, id))
        .returning(),
    );
    await recordAudit(tx, actor, {
      action: "event.status_change",
      entityType: "event",
      entityId: id,
      entityLabel: eventLabel(updated),
      changes: { status: { from: current.status, to } },
    });
    return updated;
  });
  return detail(row);
}
