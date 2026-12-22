import { sql } from "drizzle-orm";
import { timestamp, uuid } from "drizzle-orm/pg-core";

export const id = () =>
  uuid("id")
    .primaryKey()
    .default(sql`uuidv7()`);

// `updatedAt` is set by drizzle ($onUpdate) when a change goes through it. Raw SQL and updates by
// Better Auth do not: they set it themselves or leave it (a trigger on
// every table would be one more place for the rule to live).
export const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};
