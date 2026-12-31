import { DomainError } from "@/core/errors";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { recordAudit, recordChange } from "@/modules/audit";
import type { Actor } from "@/core/audit";
import { performanceSlug, performanceTimesError, type TimeSlotInput, timeSlots } from "@/core/events";
import { db, type Tx, one } from "@/db";
import { performance, season, seatingPlan, venue } from "@/db/schema";
import { freezePerformances, planOfVenue, siblingPlan, unfreezePerformance } from "./seating";
import { type EventRow, orgSettings, type Performance, type PerformanceInput, type PerformanceRow, toPerformance, write } from "./events";
import { lockEvent, lockPerformance, PERFORMANCE_LOCK } from "./locks";
import { datesInPass, placesTaken, performancesHaveOrders, refuseInSubscription } from "./places";

// Performances of an event (design doc 03 §performance): dates, venue, free places or a seating
// plan. Once the event is published, a plan is frozen as soon as a performance gets it.

/**
 * The venue's default capacity when none was given (else `fallback`); refuses archived
 * venues.
 */
async function resolveVenue(
  tx: Tx,
  venueId: string | null | undefined,
  capacity: number | null | undefined,
  fallback: number | null = null,
) {
  if (!venueId) return { venueId: null, capacity: capacity === undefined ? fallback : capacity };
  const [found] = await tx
    .select()
    .from(venue)
    .where(and(eq(venue.id, venueId), isNull(venue.archivedAt)));
  if (!found) throw new DomainError("venue_invalid");
  return { venueId, capacity: capacity === undefined ? found.defaultCapacity : capacity };
}

function checkTimes(t: { startsAt: Date; endsAt: Date | null; doorsOpenAt: Date | null }) {
  if (performanceTimesError(t)) throw new DomainError("performance_times");
}

const perfLabel = (e: Pick<EventRow, "slug">, p: Pick<PerformanceRow, "slug">) => `${e.slug}/${p.slug}`;

const auditablePerformance = (p: PerformanceRow) => ({
  startsAt: p.startsAt.toISOString(),
  endsAt: p.endsAt?.toISOString() ?? null,
  doorsOpenAt: p.doorsOpenAt?.toISOString() ?? null,
  venueId: p.venueId,
  capacity: p.capacity,
  seatingPlanId: p.seatingPlanId,
  label: p.label,
  status: p.status,
});

/** Refuses a plan that does not exist or belongs to another venue. */
async function checkPlan(tx: Tx, planId: string | null, venueId: string | null) {
  if (!planId) return;
  const found = await planOfVenue(tx, planId, venueId);
  if (found === "not_found") throw new DomainError("seating_plan_invalid");
  if (found === "other_venue") throw new DomainError("seating_plan_other_venue");
}

/** Once the event is published, a performance with a plan gets its frozen copy at once. */
async function freezeIfPublished(tx: Tx, parent: EventRow, rows: PerformanceRow[], actor: Actor) {
  if (parent.status === "draft" || rows.length === 0) return;
  if ((await freezePerformances(tx, rows, actor)).length > 0) throw new DomainError("seating_plan_not_ready");
}

export async function createPerformance(eventId: string, input: PerformanceInput, actor: Actor): Promise<Performance> {
  return write(() =>
    db().transaction(async (tx) => {
      const parent = await lockEvent(tx, eventId);
      const { timezone } = await orgSettings(tx);
      const venueId = input.venueId ?? null;
      const seatingPlanId = input.seatingPlanId === undefined ? await siblingPlan(tx, eventId, venueId) : input.seatingPlanId;
      await checkPlan(tx, seatingPlanId, venueId);
      // With a plan there are no free places (not sold next to seats yet): none given, and the venue's is not taken.
      if (seatingPlanId && input.capacity != null) throw new DomainError("capacity_with_plan");
      const place = await resolveVenue(tx, venueId, seatingPlanId ? null : input.capacity);
      const times = { startsAt: input.startsAt, endsAt: input.endsAt ?? null, doorsOpenAt: input.doorsOpenAt ?? null };
      checkTimes(times);
      const row = one(
        await tx
          .insert(performance)
          .values({ eventId, slug: performanceSlug(input.startsAt, timezone), ...times, ...place, seatingPlanId, label: input.label ?? {} })
          .returning(),
      );
      await freezeIfPublished(tx, parent, [row], actor);
      await recordChange(tx, actor, {
        action: "event.performance_create",
        entity: { type: "performance", id: row.id, label: perfLabel(parent, row) },
        after: auditablePerformance(row),
      });
      const frozen = one(await tx.select().from(performance).where(eq(performance.id, row.id)));
      return toPerformance(frozen);
    }),
  );
}

/**
 * Changes a performance (`andThen` runs in the same transaction, with what it became and was). Its URL follows a new start time only while the event is a draft;
 * after publishing, shared links must keep working.
 */
export async function updatePerformance(
  id: string,
  patch: Partial<PerformanceInput>,
  actor: Actor,
  andThen?: (tx: Tx, row: PerformanceRow, was: PerformanceRow) => Promise<void>,
): Promise<Performance> {
  return write(() =>
    db().transaction(async (tx) => {
      const { performance: current, event: parent } = await lockPerformance(tx, id);
      const { timezone } = await orgSettings(tx);
      const venueChanged = patch.venueId !== undefined && patch.venueId !== current.venueId;
      // A plan belongs to its venue: another venue drops it, unless a new one is given.
      const seatingPlanId = patch.seatingPlanId !== undefined ? patch.seatingPlanId : venueChanged ? null : current.seatingPlanId;
      if (seatingPlanId !== current.seatingPlanId) await refuseInSubscription(tx, [id]);
      // Once frozen (published), another plan or venue lets go of the copy and its seats
      // (blocked ones too): only while no seat is in a basket or sold.
      if (current.seatingPlanVersionId && (seatingPlanId !== current.seatingPlanId || venueChanged)) {
        if ((await unfreezePerformance(tx, current)) === false) throw new DomainError("seating_plan_frozen");
      }
      const newPlan = seatingPlanId !== null && seatingPlanId !== current.seatingPlanId;
      const capacity = patch.capacity !== undefined ? patch.capacity : newPlan ? null : undefined;
      const place = venueChanged
        ? await resolveVenue(tx, patch.venueId, capacity, current.capacity)
        : { venueId: current.venueId, capacity: capacity === undefined ? current.capacity : capacity };
      // Free places are not sold next to a seating plan (yet): refused when asked for, and an old one is dropped.
      if (seatingPlanId !== null) {
        if (patch.capacity != null) throw new DomainError("capacity_with_plan");
        place.capacity = null;
      }
      // An empty capacity sells without a limit: never as a side effect of removing the plan or changing the venue.
      else if (patch.capacity === undefined && place.capacity === null && (current.capacity !== null || current.seatingPlanId !== null))
        throw new DomainError("capacity_required");
      await checkPlan(tx, seatingPlanId, place.venueId);
      if (newPlan && (await datesInPass(tx, [id])).size > 0) throw new DomainError("performance_in_pass");
      // Free places that are taken have no seat: with a plan every seat would be for sale on top of them.
      if (newPlan && (await withPlacesTaken(tx, [id])).size > 0) throw new DomainError("performance_places_sold");
      else if (!newPlan) await checkCapacityCoversTaken(tx, id, current.capacity, place.capacity);
      const times = {
        startsAt: patch.startsAt ?? current.startsAt,
        endsAt: patch.endsAt === undefined ? current.endsAt : patch.endsAt,
        doorsOpenAt: patch.doorsOpenAt === undefined ? current.doorsOpenAt : patch.doorsOpenAt,
      };
      checkTimes(times);
      // A time slot is sold until it ends.
      if (current.timeSlot && times.endsAt === null) throw new DomainError("performance_times");
      const slug = parent.status === "draft" ? performanceSlug(times.startsAt, timezone) : current.slug;
      const row = one(
        await tx
          .update(performance)
          .set({
            ...times,
            ...place,
            seatingPlanId,
            slug,
            ...(patch.label !== undefined ? { label: patch.label } : {}),
            ...(patch.status !== undefined ? { status: patch.status } : {}),
          })
          .where(eq(performance.id, id))
          .returning(),
      );
      await recordChange(tx, actor, {
        action: "event.performance_update",
        entity: { type: "performance", id: id, label: perfLabel(parent, row) },
        before: auditablePerformance(current),
        after: auditablePerformance(row),
      });
      // The other performances in this venue without a plan get it too (chosen once).
      const others = newPlan ? await adoptPlan(tx, parent, row, actor) : [];
      await freezeIfPublished(tx, parent, [row, ...others], actor);
      await andThen?.(tx, row, current);
      const frozen = one(await tx.select().from(performance).where(eq(performance.id, id)));
      return toPerformance(frozen);
    }),
  );
}

/**
 * Fewer free places than are sold or in a running basket would leave a negative number for sale and
 * tickets without a place: refused, with the number taken (the lowest capacity allowed) as the message.
 * Only checked when the capacity goes down (null = unlimited); the caller holds the performance's lock, so no places are
 * taken in between.
 */
async function checkCapacityCoversTaken(tx: Tx, id: string, before: number | null, after: number | null) {
  const wanted = after ?? Infinity;
  if (wanted >= (before ?? Infinity)) return;
  const taken = (await placesTaken(tx, [id], new Date())).get(id);
  const n = (taken?.held ?? 0) + (taken?.sold ?? 0);
  if (n > wanted) throw new DomainError("capacity_below_taken", [{ path: "capacity", message: String(n) }]);
}

/** Which of these performances have free places in an order or a running basket. The caller holds their locks. */
async function withPlacesTaken(tx: Tx, performanceIds: string[]): Promise<Set<string>> {
  const taken = await placesTaken(tx, performanceIds, new Date());
  return new Set([...taken].filter(([, n]) => n.held + n.sold > 0).map(([id]) => id));
}

/**
 * Gives `from`'s plan to the event's other performances in its venue that have none. Those with free places
 * taken, or in a pass, are left as they are.
 */
async function adoptPlan(tx: Tx, parent: EventRow, from: PerformanceRow, actor: Actor): Promise<PerformanceRow[]> {
  if (!from.venueId) return [];
  // Locked first (the event already is), so no places are taken between looking and changing.
  const candidates = await tx
    .select({ id: performance.id })
    .from(performance)
    .where(
      and(
        eq(performance.eventId, parent.id),
        eq(performance.venueId, from.venueId),
        isNull(performance.seatingPlanId),
        eq(performance.timeSlot, false),
        ne(performance.id, from.id),
      ),
    )
    .orderBy(asc(performance.id))
    .for(PERFORMANCE_LOCK);
  const candidateIds = candidates.map((c) => c.id);
  const taken = await withPlacesTaken(tx, candidateIds);
  for (const p of await datesInPass(tx, candidateIds)) taken.add(p);
  const ids = candidateIds.filter((id) => !taken.has(id));
  if (ids.length === 0) return [];
  const rows = await tx
    .update(performance)
    .set({ seatingPlanId: from.seatingPlanId, capacity: null })
    .where(inArray(performance.id, ids))
    .returning();
  for (const row of rows) {
    await recordAudit(tx, actor, {
      action: "event.performance_update",
      entityType: "performance",
      entityId: row.id,
      entityLabel: perfLabel(parent, row),
      changes: { seatingPlanId: { from: null, to: row.seatingPlanId } },
    });
  }
  return rows;
}

/** Makes a day (or more, all the same) of time slots at once, with free places; all or none. */
export async function createTimeSlots(
  eventId: string,
  input: TimeSlotInput & { capacity: number | null; venueId: string | null },
  actor: Actor,
): Promise<Performance[]> {
  return write(() =>
    db().transaction(async (tx) => {
      const parent = await lockEvent(tx, eventId);
      const { timezone } = await orgSettings(tx);
      const slots = timeSlots(input, timezone);
      if (!slots) throw new DomainError("time_slots_invalid");
      const place = await resolveVenue(tx, input.venueId, input.capacity);
      const rows = await tx
        .insert(performance)
        .values(slots.map((s) => ({ eventId, slug: performanceSlug(s.startsAt, timezone), ...s, ...place, timeSlot: true })))
        .returning();
      await recordChange(tx, actor, {
        action: "event.time_slots_create",
        entity: { type: "event", id: eventId, label: parent.slug },
        after: { startsOn: input.day, endsOn: input.lastDay, slots: rows.length, capacity: input.capacity, venueId: input.venueId },
      });
      return rows.map(toPerformance);
    }),
  );
}

/** Only while the event is a draft; after publishing a performance is cancelled instead. */
export async function deletePerformance(id: string, actor: Actor): Promise<void> {
  await db().transaction(async (tx) => {
    const { performance: current, event: parent } = await lockPerformance(tx, id);
    if (parent.status !== "draft") throw new DomainError("event_not_draft");
    if (await performancesHaveOrders(tx, [id])) throw new DomainError("event_has_orders");
    await refuseInSubscription(tx, [id]);
    await tx.delete(performance).where(eq(performance.id, id));
    await recordChange(tx, actor, {
      action: "event.performance_delete",
      entity: { type: "performance", id, label: perfLabel(parent, current) },
      before: { startsAt: current.startsAt.toISOString() },
    });
  });
}

/** A seating plan to choose for a performance. Its drawing is loaded when chosen (GET /seating-plans/{id}/preview). */
export type PlanChoice = { id: string; name: string; seatCount: number; ready: boolean };

/** Seasons and active venues (with their seating plans) to choose from on the event pages. */
export async function eventChoices() {
  const [seasons, venues, plans] = await Promise.all([
    db()
      .select({ id: season.id, name: season.name, startsOn: season.startsOn, endsOn: season.endsOn })
      .from(season)
      .orderBy(desc(season.startsOn)),
    db()
      .select({ id: venue.id, name: venue.name, defaultCapacity: venue.defaultCapacity })
      .from(venue)
      .where(isNull(venue.archivedAt))
      .orderBy(asc(sql`lower(${venue.name})`)),
    db()
      .select({
        id: seatingPlan.id,
        venueId: seatingPlan.venueId,
        name: seatingPlan.name,
        seatCount: seatingPlan.seatCount,
        issueCount: seatingPlan.issueCount,
      })
      .from(seatingPlan)
      .orderBy(asc(sql`lower(${seatingPlan.name})`)),
  ]);
  const plansOf = new Map<string, PlanChoice[]>();
  for (const p of plans) {
    const list = plansOf.get(p.venueId) ?? [];
    list.push({ id: p.id, name: p.name, seatCount: p.seatCount, ready: p.issueCount === 0 });
    plansOf.set(p.venueId, list);
  }
  return { seasons, venues: venues.map((v) => ({ ...v, plans: plansOf.get(v.id) ?? [] })) };
}
