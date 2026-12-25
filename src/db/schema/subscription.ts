import { sql } from "drizzle-orm";
import { check, index, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { SUBSCRIPTION_STATUSES } from "@/core/subscriptions";
import { type LocalizedText } from "@/core/text";
import { id, timestamps } from "./columns";
import { performance } from "./event";
import { seatingPlan } from "./seating-plan";

export const subscriptionStatus = pgEnum("subscription_status", SUBSCRIPTION_STATUSES);

// A subscription ("abonnement"): the same numbered seat on a list of dates, also of different events. Its rates are
// ticket types without an event (`ticket_type.subscription_id`). Public URL: /s/<slug>.
export const subscription = pgTable(
  "subscription",
  {
    id: id(),
    slug: text("slug").notNull().unique(),
    name: jsonb("name").$type<LocalizedText>().notNull(),
    description: jsonb("description").$type<LocalizedText>().notNull().default({}),
    status: subscriptionStatus("status").notNull().default("draft"),
    // The plan all its dates have: that is what makes "the same seat" mean something.
    seatingPlanId: uuid("seating_plan_id")
      .notNull()
      .references(() => seatingPlan.id),
    salesStartAt: timestamp("sales_start_at", { withTimezone: true }),
    salesEndAt: timestamp("sales_end_at", { withTimezone: true }),
    // Whose buyers keep their seats until `renew_until` (table subscription_renewal).
    renewsId: uuid("renews_id").references((): AnyPgColumn => subscription.id),
    renewUntil: timestamp("renew_until", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [check("subscription_renewal", sql`(${t.renewsId} is null) = (${t.renewUntil} is null)`)],
);

export const subscriptionPerformance = pgTable(
  "subscription_performance",
  {
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => subscription.id, { onDelete: "cascade" }),
    performanceId: uuid("performance_id")
      .notNull()
      .references(() => performance.id),
  },
  (t) => [
    primaryKey({ columns: [t.subscriptionId, t.performanceId] }),
    index("subscription_performance_performance_idx").on(t.performanceId),
  ],
);
