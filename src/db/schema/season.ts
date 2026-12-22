import { sql } from "drizzle-orm";
import { check, date, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { type LocalizedText } from "@/core/text";
import { id, timestamps } from "./columns";

// A season: a period the organization chooses itself, e.g. "Seizoen 2027–2028"
// (design doc 03 §season). Events can belong to one; later also season passes. Seasons never
// overlap: an exclusion constraint in migration 0009_season_no_overlap.
export const season = pgTable(
  "season",
  {
    id: id(),
    name: jsonb("name").$type<LocalizedText>().notNull(),
    // For the public season page (M2). Made from the name once; does not follow renames.
    slug: text("slug").notNull().unique(),
    // Calendar days in the organization's time zone, both inclusive.
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    endsOn: date("ends_on", { mode: "string" }).notNull(),
    ...timestamps,
  },
  (t) => [check("season_dates", sql`${t.endsOn} >= ${t.startsOn}`)],
);
