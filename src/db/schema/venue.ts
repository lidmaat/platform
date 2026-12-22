import { sql } from "drizzle-orm";
import { check, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { Address } from "@/core/address";
import { id, timestamps } from "./columns";

// A place where performances happen (design doc 03 §venue). Seating plans and performances
// refer to it. Archived = hidden from choices, but old events keep pointing to it.
export const venue = pgTable(
  "venue",
  {
    id: id(),
    name: text("name").notNull(),
    address: jsonb("address").$type<Address>(),
    // Internal, never shown to visitors ("key at the caretaker's").
    notes: text("notes"),
    // Filled in for a new performance with free seating in this venue.
    defaultCapacity: integer("default_capacity"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("venue_name_unique")
      .on(sql`lower(${t.name})`)
      .where(sql`${t.archivedAt} is null`),
    check("venue_capacity_positive", sql`${t.defaultCapacity} is null or ${t.defaultCapacity} > 0`),
  ],
);
