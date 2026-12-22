import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, real, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { type StoredLayout } from "@/seating/layout";
import { id, timestamps } from "./columns";
import { venue } from "./venue";

// A seating plan of a venue (design doc 03 §seating_plan). `draft_layout` is the working copy the
// editor saves; `revision` goes up with every save, so two people editing at once notice it.
// It may be in an older format version: read it with readLayout.
export const seatingPlan = pgTable(
  "seating_plan",
  {
    id: id(),
    venueId: uuid("venue_id")
      .notNull()
      .references(() => venue.id),
    name: text("name").notNull(),
    draftLayout: jsonb("draft_layout").$type<StoredLayout>().notNull(),
    revision: integer("revision").notNull().default(1),
    // Worked out from the draft layout whenever it is saved, so lists and choices need not
    // read the layout. 0 and 0 is never a real pair (a plan without seats has an issue): it
    // means "not worked out yet", and startup does that (backfillPlanCounts).
    seatCount: integer("seat_count").notNull().default(0),
    issueCount: integer("issue_count").notNull().default(0),
    ...timestamps,
  },
  (t) => [index("seating_plan_venue_idx").on(t.venueId)],
);

// Frozen copies of a plan, made when an event is published. Never changed:
// performances and sold seats point to them. `revision` is the plan's revision it was taken
// from: publishing again without a change in between reuses the copy.
export const seatingPlanVersion = pgTable(
  "seating_plan_version",
  {
    id: id(),
    seatingPlanId: uuid("seating_plan_id")
      .notNull()
      .references(() => seatingPlan.id),
    version: integer("version").notNull(),
    layout: jsonb("layout").$type<StoredLayout>().notNull(),
    seatCount: integer("seat_count").notNull(),
    revision: integer("revision").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("seating_plan_version_unique").on(t.seatingPlanId, t.version),
    // For performance_seating_plan_version_fk: a performance's copy is of its own plan.
    unique("seating_plan_version_plan_id_unique").on(t.seatingPlanId, t.id),
  ],
);

// The seats of a frozen copy, one row each (design doc 03 §seat), so seat statuses per
// performance can point to them. Neighbours ("no single seats") come from the copy's layout
// (src/seating/layout.ts) when they are needed.
export const seat = pgTable(
  "seat",
  {
    id: id(),
    seatingPlanVersionId: uuid("seating_plan_version_id")
      .notNull()
      .references(() => seatingPlanVersion.id),
    seatKey: text("seat_key").notNull(),
    sectionKey: text("section_key").notNull(),
    /** "row" or "table": what `group_label` is. */
    groupKind: text("group_kind").notNull(),
    groupLabel: text("group_label").notNull(),
    label: text("label").notNull(),
    zoneKey: text("zone_key"),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'`),
    x: real("x").notNull(),
    y: real("y").notNull(),
    sortOrder: integer("sort_order").notNull(),
  },
  (t) => [unique("seat_version_key_unique").on(t.seatingPlanVersionId, t.seatKey)],
);
