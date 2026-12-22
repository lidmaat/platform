import { and, asc, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { recordAudit } from "@/modules/audit";
import { type Actor } from "@/core/audit";
import { type LocalizedText } from "@/core/text";
import { db, one, type Reader, type Tx } from "@/db";
import { performance, performanceSeat, seat, seatingPlan, seatingPlanVersion, venue } from "@/db/schema";
import { layoutIssues } from "@/seating/rules";
import { singleSeatRule } from "@/seating/singles";
import { type Layout, listSeats, readLayout, seatsPerZone } from "@/seating/layout";
import { DomainError } from "@/core/errors";
import { MAX_BLOCK_REASON } from "@/core/constants";
import { type SeatStatus } from "@/core/events";
import { announceSeatChanges } from "./live-seats";
import { frozenLayout, frozenLayouts } from "./frozen-layout";
import { lockPerformance } from "./locks";

// Numbered seats for performances (design doc 03 §seating_plan_version). A performance
// chooses a seating plan of its venue; when the event is published the plan is frozen: a
// copy that never changes, its seats as rows, and per performance a status for every seat.
// Editing the plan afterwards does not touch published performances.

type PerformanceRow = typeof performance.$inferSelect;

/** Seats inserted per statement (Postgres allows at most 65535 parameters). */
const SEAT_BATCH = 1000;

/** Whether each plan can be used: it exists and has no issues (layoutIssues, counted when it was saved). */
export async function plansReady(q: Reader, planIds: readonly string[]): Promise<Map<string, boolean>> {
  if (planIds.length === 0) return new Map();
  const rows = await q
    .select({ id: seatingPlan.id, issueCount: seatingPlan.issueCount })
    .from(seatingPlan)
    .where(inArray(seatingPlan.id, [...new Set(planIds)]));
  return new Map(rows.map((r) => [r.id, r.issueCount === 0]));
}

/** Which of these frozen copies are older than their plan: it was saved since they were made. */
export async function outdatedVersions(q: Reader, versionIds: readonly string[]): Promise<Set<string>> {
  if (versionIds.length === 0) return new Set();
  const rows = await q
    .select({ id: seatingPlanVersion.id })
    .from(seatingPlanVersion)
    .innerJoin(seatingPlan, eq(seatingPlan.id, seatingPlanVersion.seatingPlanId))
    .where(and(inArray(seatingPlanVersion.id, [...new Set(versionIds)]), ne(seatingPlanVersion.revision, seatingPlan.revision)));
  return new Set(rows.map((r) => r.id));
}

/**
 * The frozen copy of the plan as it is now: the last copy when the plan was not saved since,
 * else a new one with its seats. Null when the plan has issues (not usable).
 */
async function frozenVersion(tx: Tx, planId: string, actor: Actor): Promise<string | null> {
  // One freeze per plan at a time: two events published at once share the copy.
  const [plan] = await tx
    .select({ plan: seatingPlan, venueName: venue.name })
    .from(seatingPlan)
    .innerJoin(venue, eq(venue.id, seatingPlan.venueId))
    .where(eq(seatingPlan.id, planId))
    .for("update", { of: [seatingPlan] });
  if (!plan) return null;
  const layout = readLayout(plan.plan.draftLayout);
  if (layoutIssues(layout).length > 0) return null;
  const [last] = await tx
    .select({ id: seatingPlanVersion.id, version: seatingPlanVersion.version, revision: seatingPlanVersion.revision })
    .from(seatingPlanVersion)
    .where(eq(seatingPlanVersion.seatingPlanId, planId))
    .orderBy(desc(seatingPlanVersion.version))
    .limit(1);
  if (last && last.revision === plan.plan.revision) return last.id;

  const seats = listSeats(layout);
  const version = (last?.version ?? 0) + 1;
  const created = one(
    await tx
      .insert(seatingPlanVersion)
      .values({ seatingPlanId: planId, version, layout, seatCount: seats.length, revision: plan.plan.revision })
      .returning({ id: seatingPlanVersion.id }),
  );
  for (let i = 0; i < seats.length; i += SEAT_BATCH) {
    await tx.insert(seat).values(
      seats.slice(i, i + SEAT_BATCH).map((s) => ({
        seatingPlanVersionId: created.id,
        seatKey: s.key,
        sectionKey: s.sectionKey,
        groupKind: s.groupKind,
        groupLabel: s.groupLabel,
        label: s.label,
        zoneKey: s.zone,
        tags: s.tags,
        x: s.x,
        y: s.y,
        sortOrder: s.sortOrder,
      })),
    );
  }
  await recordAudit(tx, actor, {
    action: "venue.seating_plan_freeze",
    entityType: "seating_plan",
    entityId: planId,
    entityLabel: `${plan.venueName}: ${plan.plan.name}`,
    changes: { version: { to: version }, seatCount: { to: seats.length } },
  });
  return created.id;
}

/**
 * Freezes the plan of every scheduled performance that has one but no copy yet, and gives
 * each of its seats a status (available) for that performance. Returns the performances
 * whose plan has issues: those stay as they are (the caller refuses).
 */
export async function freezePerformances(tx: Tx, rows: readonly PerformanceRow[], actor: Actor): Promise<string[]> {
  const versions = new Map<string, string | null>();
  const notReady: string[] = [];
  for (const row of rows) {
    if (!row.seatingPlanId || row.seatingPlanVersionId || row.status !== "scheduled") continue;
    if (!versions.has(row.seatingPlanId)) versions.set(row.seatingPlanId, await frozenVersion(tx, row.seatingPlanId, actor));
    const versionId = versions.get(row.seatingPlanId);
    if (!versionId) {
      notReady.push(row.id);
      continue;
    }
    await tx.update(performance).set({ seatingPlanVersionId: versionId }).where(eq(performance.id, row.id));
    await tx.execute(sql`
      insert into performance_seat (performance_id, seat_id)
      select ${row.id}, ${seat.id} from ${seat} where ${seat.seatingPlanVersionId} = ${versionId}
      on conflict do nothing`);
  }
  return notReady;
}

/** A plan of this venue, or why not. */
export async function planOfVenue(tx: Tx, planId: string, venueId: string | null): Promise<"ok" | "not_found" | "other_venue"> {
  const [found] = await tx.select({ venueId: seatingPlan.venueId }).from(seatingPlan).where(eq(seatingPlan.id, planId));
  if (!found) return "not_found";
  return found.venueId === venueId ? "ok" : "other_venue";
}

/** The plan another performance of the event in this venue already has (the first by date). */
export async function siblingPlan(tx: Tx, eventId: string, venueId: string | null): Promise<string | null> {
  if (!venueId) return null;
  const [found] = await tx
    .select({ planId: performance.seatingPlanId })
    .from(performance)
    .where(and(eq(performance.eventId, eventId), eq(performance.venueId, venueId), sql`${performance.seatingPlanId} is not null`))
    .orderBy(performance.startsAt)
    .limit(1);
  return found?.planId ?? null;
}

/** A seating zone of an event: its price zone, with the seats it has. */
export type EventZone = { key: string; name: LocalizedText; color: string; seatCount: number };

/**
 * The zones of the plans the event's performances use (the frozen copy once there is one,
 * else the plan as it is now), each once, in plan order. Zones without seats are left out.
 */
export async function zonesOf(
  rows: readonly Pick<PerformanceRow, "seatingPlanId" | "seatingPlanVersionId">[],
  q: Reader = db(),
): Promise<EventZone[]> {
  const versionIds = [...new Set(rows.flatMap((r) => (r.seatingPlanVersionId ? [r.seatingPlanVersionId] : [])))];
  const planIds = [...new Set(rows.flatMap((r) => (r.seatingPlanId && !r.seatingPlanVersionId ? [r.seatingPlanId] : [])))];
  const [versions, plans] = await Promise.all([
    frozenLayouts(q, versionIds),
    planIds.length ? q.select({ layout: seatingPlan.draftLayout }).from(seatingPlan).where(inArray(seatingPlan.id, planIds)) : [],
  ]);
  const zones = new Map<string, EventZone>();
  for (const layout of [...versions.values(), ...plans.map((p) => readLayout(p.layout))]) {
    const counts = seatsPerZone(layout);
    for (const z of layout.zones) {
      const seats = counts.get(z.key) ?? 0;
      if (seats === 0) continue;
      const known = zones.get(z.key);
      zones.set(
        z.key,
        known ? { ...known, seatCount: known.seatCount + seats } : { key: z.key, name: z.name, color: z.color, seatCount: seats },
      );
    }
  }
  return [...zones.values()];
}

// ---------- The seats of a performance ----------

// Blocking seats that are not for sale (camera,
// technique, guests), and renewing the frozen copy of the plan while nothing is sold.
// Holding and selling come with the sales.

export type PerformanceSeats = {
  performanceId: string;
  eventId: string;
  seatingPlanId: string;
  planName: string;
  /** The frozen copy once the event is published, else the plan as it is now. */
  layout: Layout;
  frozen: boolean;
  /** Frozen, and the plan was saved since: renewing would take the newer plan. */
  outdated: boolean;
  /** Per seat key; all free until the plan is copied (the first block does that). */
  seats: { key: string; status: SeatStatus; blockReason: string | null }[];
};

/** At most this many characters in a block reason. */
export { MAX_BLOCK_REASON };

export async function getPerformanceSeats(id: string): Promise<PerformanceSeats | null> {
  const [found] = await db()
    .select({ performance, plan: seatingPlan })
    .from(performance)
    .innerJoin(seatingPlan, eq(seatingPlan.id, performance.seatingPlanId))
    .where(eq(performance.id, id));
  if (!found) return null;
  const versionId = found.performance.seatingPlanVersionId;
  const [version] = versionId ? await db().select().from(seatingPlanVersion).where(eq(seatingPlanVersion.id, versionId)) : [];
  const layout = readLayout(version?.layout ?? found.plan.draftLayout);
  const seats = versionId
    ? await db()
        .select({ key: seat.seatKey, status: performanceSeat.status, blockReason: performanceSeat.blockReason })
        .from(performanceSeat)
        .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
        .where(eq(performanceSeat.performanceId, id))
        .orderBy(seat.sortOrder)
    : // Not copied yet: every seat is free. Blocking one makes the copy (`blockSeats`).
      listSeats(layout).map((s): PerformanceSeats["seats"][number] => ({ key: s.key, status: "available", blockReason: null }));
  return {
    performanceId: id,
    eventId: found.performance.eventId,
    seatingPlanId: found.plan.id,
    planName: found.plan.name,
    layout,
    frozen: !!version,
    outdated: !!version && version.revision !== found.plan.revision,
    seats,
  };
}

const perfLabel = (slug: string, row: PerformanceRow) => `${slug}/${row.slug}`;

/** The performance's seat rows with these keys and one of these statuses, locked. */
async function seatRows(tx: Tx, row: PerformanceRow, keys: readonly string[], statuses: SeatStatus[]) {
  if (!row.seatingPlanVersionId) throw new DomainError("seating_not_frozen");
  return (
    tx
      .select({ seatId: performanceSeat.seatId, key: seat.seatKey })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      // The version as well: then Postgres finds the seats by (version, seat_key) instead of reading the whole hall.
      .where(
        and(
          eq(performanceSeat.performanceId, row.id),
          eq(seat.seatingPlanVersionId, row.seatingPlanVersionId),
          inArray(seat.seatKey, [...keys]),
          inArray(performanceSeat.status, statuses),
        ),
      )
      .for("update", { of: [performanceSeat] })
  );
}

/**
 * How many free seats blocking `keys` would leave alone ("no single seats", design doc 05 §4). Staff are
 * only warned: they may have good reasons. Counted before the change, in the same transaction.
 */
async function singlesLeftBy(tx: Tx, row: PerformanceRow, keys: readonly string[]): Promise<number> {
  if (!row.seatingPlanVersionId) return 0;
  const [layout, seats] = await Promise.all([
    frozenLayout(tx, row.seatingPlanVersionId),
    tx
      .select({ key: seat.seatKey, status: performanceSeat.status })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      .where(eq(performanceSeat.performanceId, row.id)),
  ]);
  if (!layout) return 0;
  const free = new Set(seats.filter((s) => s.status === "available").map((s) => s.key));
  return singleSeatRule(layout).newSingles(keys, (key) => free.has(key)).length;
}

/**
 * The performance with its own copy of the plan: made now when there is none yet, so seats can be blocked
 * before the event is published (and thus before anyone can buy them).
 */
async function withCopy(tx: Tx, row: PerformanceRow, actor: Actor): Promise<PerformanceRow> {
  if (row.seatingPlanVersionId) return row;
  if (!row.seatingPlanId || row.status !== "scheduled") throw new DomainError("seating_not_frozen");
  const notReady = await freezePerformances(tx, [row], actor);
  if (notReady.length) throw new DomainError("seating_plan_not_ready");
  return one(await tx.select().from(performance).where(eq(performance.id, row.id)));
}

/**
 * Blocks free seats (or changes the reason of blocked ones). Seats in a basket or sold are
 * left as they are: `skipped`. `singles` warns about free seats this leaves alone.
 */
export async function blockSeats(
  id: string,
  keys: readonly string[],
  reason: string | null,
  actor: Actor,
): Promise<{ changed: number; skipped: number; singles: number }> {
  return db().transaction(async (tx) => {
    const {
      performance: locked,
      event: { slug, settings },
    } = await lockPerformance(tx, id);
    const row = await withCopy(tx, locked, actor);
    const rows = await seatRows(tx, row, keys, ["available", "blocked"]);
    const singles =
      settings.preventSingleSeats === false
        ? 0
        : await singlesLeftBy(
            tx,
            row,
            rows.map((r) => r.key),
          );
    if (rows.length) {
      await tx
        .update(performanceSeat)
        .set({ status: "blocked", blockReason: reason })
        .where(
          and(
            eq(performanceSeat.performanceId, id),
            inArray(
              performanceSeat.seatId,
              rows.map((r) => r.seatId),
            ),
          ),
        );
      await recordAudit(tx, actor, {
        action: "event.seats_block",
        entityType: "performance",
        entityId: id,
        entityLabel: perfLabel(slug, row),
        changes: { seats: { to: rows.map((r) => r.key).slice(0, 50) }, count: { to: rows.length }, reason: { to: reason } },
      });
      await announceSeatChanges(tx, id, Object.fromEntries(rows.map((r) => [r.key, "blocked" as const])));
    }
    return { changed: rows.length, skipped: new Set(keys).size - rows.length, singles };
  });
}

/** Makes blocked seats free again. */
export async function unblockSeats(
  id: string,
  keys: readonly string[],
  actor: Actor,
): Promise<{ changed: number; skipped: number; singles: number }> {
  return db().transaction(async (tx) => {
    const {
      performance: row,
      event: { slug },
    } = await lockPerformance(tx, id);
    const rows = await seatRows(tx, row, keys, ["blocked"]);
    if (rows.length) {
      await tx
        .update(performanceSeat)
        .set({ status: "available", blockReason: null })
        .where(
          and(
            eq(performanceSeat.performanceId, id),
            inArray(
              performanceSeat.seatId,
              rows.map((r) => r.seatId),
            ),
          ),
        );
      await recordAudit(tx, actor, {
        action: "event.seats_unblock",
        entityType: "performance",
        entityId: id,
        entityLabel: perfLabel(slug, row),
        changes: { seats: { from: rows.map((r) => r.key).slice(0, 50) }, count: { to: rows.length } },
      });
      await announceSeatChanges(tx, id, Object.fromEntries(rows.map((r) => [r.key, "available" as const])));
    }
    return { changed: rows.length, skipped: new Set(keys).size - rows.length, singles: 0 };
  });
}

/**
 * Lets go of the frozen copy: the seat statuses go, the performance has its plan but no copy.
 * Refused (false) while a seat is in a basket or sold. Returns the blocked seats (key and
 * reason), so they can be blocked again in a new copy.
 */
export async function unfreezePerformance(tx: Tx, row: PerformanceRow): Promise<{ key: string; reason: string | null }[] | false> {
  if (!row.seatingPlanVersionId) return [];
  // The seat rows first, in the order holds take them: a hold that commits between the count and the delete below
  // would otherwise lose its seats (and its buyer the seats they are paying for).
  await tx
    .select({ seatId: performanceSeat.seatId })
    .from(performanceSeat)
    .where(eq(performanceSeat.performanceId, row.id))
    .orderBy(asc(performanceSeat.seatId))
    .for("update");
  const taken = one(
    await tx
      .select({ n: count() })
      .from(performanceSeat)
      .where(and(eq(performanceSeat.performanceId, row.id), inArray(performanceSeat.status, ["held", "sold"]))),
  );
  if (taken.n > 0) return false;
  const blocked = await tx
    .select({ key: seat.seatKey, reason: performanceSeat.blockReason })
    .from(performanceSeat)
    .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
    .where(and(eq(performanceSeat.performanceId, row.id), eq(performanceSeat.status, "blocked")));
  await tx.delete(performanceSeat).where(eq(performanceSeat.performanceId, row.id));
  await tx.update(performance).set({ seatingPlanVersionId: null }).where(eq(performance.id, row.id));
  return blocked;
}

/** Blocks these seats again (in the performance's current copy), where they still exist. */
async function reblock(tx: Tx, performanceId: string, blocked: { key: string; reason: string | null }[]): Promise<number> {
  if (blocked.length === 0) return 0;
  // One statement, the seats as one jsonb parameter (drizzle spreads a JS array into a list).
  const res = await tx.execute(sql`
    update ${performanceSeat} set status = 'blocked', block_reason = b.reason
    from ${seat}, jsonb_to_recordset(${JSON.stringify(blocked)}::jsonb) as b(key text, reason text)
    where ${performanceSeat.seatId} = ${seat.id} and ${performanceSeat.performanceId} = ${performanceId} and ${seat.seatKey} = b.key`);
  return res.rowCount ?? 0;
}

/**
 * Takes the plan as it is now: a new frozen copy (or the latest, when unchanged) and new
 * seat statuses. Only while no seat is in a basket or sold. Blocked seats stay blocked where
 * their seat still exists; `droppedBlocks` were on seats the plan no longer has.
 */
export async function renewSeating(id: string, actor: Actor): Promise<{ droppedBlocks: number }> {
  return db().transaction(async (tx) => {
    const {
      performance: row,
      event: { slug },
    } = await lockPerformance(tx, id);
    if (!row.seatingPlanVersionId) throw new DomainError("seating_not_frozen");
    const blocked = await unfreezePerformance(tx, row);
    if (blocked === false) throw new DomainError("seats_taken");
    const notReady = await freezePerformances(tx, [{ ...row, seatingPlanVersionId: null }], actor);
    if (notReady.length) throw new DomainError("seating_plan_not_ready");
    const kept = await reblock(tx, id, blocked);
    const renewed = one(await tx.select({ versionId: performance.seatingPlanVersionId }).from(performance).where(eq(performance.id, id)));
    await recordAudit(tx, actor, {
      action: "event.performance_seating_renew",
      entityType: "performance",
      entityId: id,
      entityLabel: perfLabel(slug, row),
      changes: {
        seatingPlanVersionId: { from: row.seatingPlanVersionId, to: renewed.versionId },
        droppedBlocks: { to: blocked.length - kept },
      },
    });
    return { droppedBlocks: blocked.length - kept };
  });
}
