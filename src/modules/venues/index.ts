import { asc, eq, isNull, sql } from "drizzle-orm";
import { recordAudit, recordChange } from "@/modules/audit";
import type { Address } from "@/core/address";
import type { Actor } from "@/core/audit";
import { db, lockRow, one, withPgErrors } from "@/db";
import { venue } from "@/db/schema";

// Venues (design doc 03 §venue, page /dashboard/tickets/venues). Input is validated by the API; this module
// keeps the rules: unique names among active venues, delete only while nothing uses it.

export type Venue = {
  id: string;
  name: string;
  address: Address | null;
  notes: string | null;
  defaultCapacity: number | null;
  archived: boolean;
};

export type VenueInput = {
  name: string;
  address: Address | null;
  notes: string | null;
  defaultCapacity: number | null;
};

type Row = typeof venue.$inferSelect;

const toVenue = (row: Row): Venue => ({
  id: row.id,
  name: row.name,
  address: row.address,
  notes: row.notes,
  defaultCapacity: row.defaultCapacity,
  archived: row.archivedAt !== null,
});

// The fields worth recording; the rest (timestamps) is noise in the audit trail.
const auditable = (v: Pick<Row, "name" | "address" | "notes" | "defaultCapacity">) => ({
  name: v.name,
  address: v.address,
  notes: v.notes,
  defaultCapacity: v.defaultCapacity,
});

/** Active venues by name; archived ones too when asked (after the active ones). */
export async function listVenues(options: { includeArchived?: boolean } = {}): Promise<Venue[]> {
  const rows = await db()
    .select()
    .from(venue)
    .where(options.includeArchived ? undefined : isNull(venue.archivedAt))
    .orderBy(sql`${venue.archivedAt} is not null`, asc(sql`lower(${venue.name})`));
  return rows.map(toVenue);
}

export async function getVenue(id: string): Promise<Venue | null> {
  const [row] = await db().select().from(venue).where(eq(venue.id, id));
  return row ? toVenue(row) : null;
}

/** A duplicate active name becomes venue_name_taken. */
const write = <T>(fn: () => Promise<T>) => withPgErrors(fn, { unique: { venue_name_unique: "venue_name_taken" } });

export async function createVenue(input: VenueInput, actor: Actor): Promise<Venue> {
  return write(() =>
    db().transaction(async (tx) => {
      const row = one(await tx.insert(venue).values(input).returning());
      await recordChange(tx, actor, {
        action: "venue.create",
        entity: { type: "venue", id: row.id, label: row.name },
        after: auditable(row),
      });
      return toVenue(row);
    }),
  );
}

/** Changes the given fields. `archived` archives or restores. */
export async function updateVenue(id: string, patch: Partial<VenueInput> & { archived?: boolean }, actor: Actor): Promise<Venue> {
  return write(() =>
    db().transaction(async (tx) => {
      const current = await lockRow(tx, venue, id, "venue_not_found");
      const { archived, ...fields } = patch;
      const archivedAt = archived === undefined ? current.archivedAt : archived ? (current.archivedAt ?? new Date()) : null;
      const row = one(
        await tx
          .update(venue)
          .set({ ...fields, archivedAt })
          .where(eq(venue.id, id))
          .returning(),
      );

      await recordChange(tx, actor, {
        action: "venue.update",
        entity: { type: "venue", id: id, label: row.name },
        before: auditable(current),
        after: auditable({ ...current, ...fields }),
      });
      if ((current.archivedAt === null) !== (row.archivedAt === null)) {
        await recordAudit(tx, actor, {
          action: row.archivedAt ? "venue.archive" : "venue.restore",
          entityType: "venue",
          entityId: id,
          entityLabel: row.name,
        });
      }
      return toVenue(row);
    }),
  );
}

/**
 * Deletes a venue nothing refers to. Once seating plans or performances use it, their
 * foreign keys refuse the delete: archive it instead.
 */
export async function deleteVenue(id: string, actor: Actor): Promise<void> {
  await withPgErrors(
    () =>
      db().transaction(async (tx) => {
        const current = await lockRow(tx, venue, id, "venue_not_found");
        await tx.delete(venue).where(eq(venue.id, id));
        await recordChange(tx, actor, {
          action: "venue.delete",
          entity: { type: "venue", id, label: current.name },
          before: auditable(current),
        });
      }),
    { foreignKey: "venue_in_use" },
  );
}
export {
  createSeatingPlan,
  deleteSeatingPlan,
  getSeatingPlan,
  importSeatingPlan,
  listSeatingPlans,
  renameSeatingPlan,
  saveSeatingPlanLayout,
  type SeatingPlanSummary,
} from "./seating-plans";
