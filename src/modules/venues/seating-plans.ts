import { DomainError } from "@/core/errors";
import { and, asc, eq, inArray, isNull, notExists, sql } from "drizzle-orm";
import { recordAudit, recordChange } from "@/modules/audit";
import type { Actor } from "@/core/audit";
import { db, lockRow, one, withPgErrors } from "@/db";
import { performance, seat, seatingPlan, seatingPlanVersion, venue } from "@/db/schema";
import { GridImportFailed, importGridLayout } from "@/modules/venues/import-grid";
import { countSeats, type Layout, newPlanLayout, readLayout } from "@/seating/layout";
import { type LayoutIssue, layoutIssues } from "@/seating/rules";

// Seating plans of a venue (design doc 03 §seating_plan). The editor saves the working copy
// (draft layout) often; those saves are not in the audit trail, creating, renaming,
// deleting and freezing a plan are.

export type SeatingPlanSummary = {
  id: string;
  venueId: string;
  name: string;
  seatCount: number;
  /** How many things still block using the plan (layoutIssues). */
  issueCount: number;
  revision: number;
  updatedAt: Date;
};
export type SeatingPlan = SeatingPlanSummary & { layout: Layout; issues: LayoutIssue[] };

type Row = typeof seatingPlan.$inferSelect;

/** What is stored next to a layout, so lists need not read it. */
const countsOf = (layout: Layout) => ({ seatCount: countSeats(layout), issueCount: layoutIssues(layout).length });

const summary = (r: Row): SeatingPlanSummary => ({
  id: r.id,
  venueId: r.venueId,
  name: r.name,
  seatCount: r.seatCount,
  issueCount: r.issueCount,
  revision: r.revision,
  updatedAt: r.updatedAt,
});
/** Plans saved in an older format are read in the current one (layout.ts, upgradeLayout). */
const full = (r: Row): SeatingPlan => {
  const layout = readLayout(r.draftLayout);
  return { ...summary(r), layout, issues: layoutIssues(layout) };
};

export async function listSeatingPlans(venueId: string): Promise<SeatingPlanSummary[]> {
  const rows = await db()
    .select()
    .from(seatingPlan)
    .where(eq(seatingPlan.venueId, venueId))
    .orderBy(asc(sql`lower(${seatingPlan.name})`));
  return rows.map(summary);
}

export async function getSeatingPlan(id: string): Promise<SeatingPlan | null> {
  const [row] = await db().select().from(seatingPlan).where(eq(seatingPlan.id, id));
  return row ? full(row) : null;
}

async function create(venueId: string, name: string, layout: Layout, actor: Actor, source: "empty" | "import"): Promise<SeatingPlan> {
  return db().transaction(async (tx) => {
    const [hall] = await tx
      .select({ name: venue.name })
      .from(venue)
      .where(and(eq(venue.id, venueId), isNull(venue.archivedAt)))
      .for("share");
    if (!hall) throw new DomainError("venue_not_found");
    const row = one(
      await tx
        .insert(seatingPlan)
        .values({ venueId, name, draftLayout: layout, ...countsOf(layout) })
        .returning(),
    );
    await recordAudit(tx, actor, {
      action: "venue.seating_plan_create",
      entityType: "seating_plan",
      entityId: row.id,
      entityLabel: `${hall.name}: ${name}`,
      changes: { name: { to: name }, source: { to: source }, seatCount: { to: countSeats(layout) } },
    });
    return full(row);
  });
}

/** An empty plan, to draw in the editor. */
export function createSeatingPlan(venueId: string, name: string, actor: Actor): Promise<SeatingPlan> {
  return create(venueId, name, newPlanLayout(), actor, "empty");
}

/** A plan from a file of another system (for now: the grid format, src/modules/venues/import-grid.ts). */
export async function importSeatingPlan(venueId: string, input: { name?: string; data: unknown }, actor: Actor): Promise<SeatingPlan> {
  let imported: ReturnType<typeof importGridLayout>;
  try {
    imported = importGridLayout(input.data);
    // It may still be more than a plan can hold (size, seats).
    readLayout(imported.layout);
  } catch (err) {
    if (err instanceof GridImportFailed) {
      throw new DomainError(
        "import_failed",
        err.problems.map(({ code, ...at }) => ({ path: JSON.stringify(at), message: code })),
      );
    }
    // Not even the shape of the format.
    throw new DomainError("import_failed");
  }
  return create(venueId, input.name?.trim() || imported.name, imported.layout, actor, "import");
}

/**
 * Saves the editor's working copy. `revision` is the one the editor started from: when
 * someone else saved in between, nothing is saved (revision_conflict) and the editor
 * reloads. Unless what is stored is this very layout: an earlier try whose answer got lost. A draft may have issues (layoutIssues); they block using it, not saving it.
 */
export async function saveSeatingPlanLayout(id: string, input: { revision: number; layout: Layout }): Promise<SeatingPlanSummary> {
  const [row] = await db()
    .update(seatingPlan)
    .set({ draftLayout: input.layout, ...countsOf(input.layout), revision: sql`${seatingPlan.revision} + 1` })
    .where(and(eq(seatingPlan.id, id), eq(seatingPlan.revision, input.revision)))
    .returning();
  if (row) return summary(row);
  const [current] = await db()
    .select({ plan: seatingPlan, same: sql<boolean>`${seatingPlan.draftLayout} = ${JSON.stringify(input.layout)}::jsonb` })
    .from(seatingPlan)
    .where(eq(seatingPlan.id, id));
  if (!current) throw new DomainError("seating_plan_not_found");
  if (!current.same) throw new DomainError("revision_conflict");
  return summary(current.plan);
}

export async function renameSeatingPlan(id: string, name: string, actor: Actor): Promise<SeatingPlan> {
  return db().transaction(async (tx) => {
    const current = await lockRow(tx, seatingPlan, id, "seating_plan_not_found");
    const row = one(await tx.update(seatingPlan).set({ name }).where(eq(seatingPlan.id, id)).returning());
    await recordChange(tx, actor, {
      action: "venue.seating_plan_rename",
      entity: { type: "seating_plan", id, label: name },
      before: { name: current.name },
      after: { name },
    });
    return full(row);
  });
}

/**
 * Only while no performance uses it (chosen, or frozen). Frozen copies no performance uses
 * anymore (its event was deleted, or it got a newer copy) go with it.
 */
export async function deleteSeatingPlan(id: string, actor: Actor): Promise<void> {
  await withPgErrors(
    () =>
      db().transaction(async (tx) => {
        const current = await lockRow(tx, seatingPlan, id, "seating_plan_not_found");
        // A copy still in use stays: the foreign keys then refuse the delete (seating_plan_in_use).
        const unused = tx
          .select({ id: seatingPlanVersion.id })
          .from(seatingPlanVersion)
          .where(
            and(
              eq(seatingPlanVersion.seatingPlanId, id),
              notExists(
                tx.select({ id: performance.id }).from(performance).where(eq(performance.seatingPlanVersionId, seatingPlanVersion.id)),
              ),
            ),
          );
        await tx.delete(seat).where(inArray(seat.seatingPlanVersionId, unused));
        await tx.delete(seatingPlanVersion).where(inArray(seatingPlanVersion.id, unused));
        await tx.delete(seatingPlan).where(eq(seatingPlan.id, id));
        await recordAudit(tx, actor, {
          action: "venue.seating_plan_delete",
          entityType: "seating_plan",
          entityId: id,
          entityLabel: current.name,
          changes: { name: { from: current.name }, seatCount: { from: current.seatCount } },
        });
      }),
    { foreignKey: "seating_plan_in_use" },
  );
}
