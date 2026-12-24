import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { DISCOUNT_KINDS } from "@/core/discounts";
import { type LocalizedText } from "@/core/text";
import { id, timestamps } from "./columns";
import { event } from "./event";
import { order } from "./order";
import { subscription } from "./subscription";
import { ticketType } from "./ticket-type";

export const discountKind = pgEnum("discount_kind", DISCOUNT_KINDS);

// A discount ("korting"): counts by itself, or for who types its code. The rules are in src/core/discounts.ts.
export const discount = pgTable(
  "discount",
  {
    id: id(),
    name: jsonb("name").$type<LocalizedText>().notNull(),
    // In capitals (normalizeCode). Null = counts by itself.
    code: text("code").unique(),
    active: boolean("active").notNull().default(true),
    kind: discountKind("kind").notNull(),
    value: integer("value").notNull(),
    combinable: boolean("combinable").notNull().default(false),
    /** False = only for what is in `discount_target`, also once that is deleted. */
    allTickets: boolean("all_tickets").notNull().default(true),
    minTickets: integer("min_tickets"),
    minDates: integer("min_dates"),
    maxTicketsPerOrder: integer("max_tickets_per_order"),
    maxUses: integer("max_uses"),
    validFrom: timestamp("valid_from", { withTimezone: true }),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    check("discount_value", sql`${t.value} > 0 and (${t.kind} <> 'percentage' or ${t.value} <= 100)`),
    check(
      "discount_limits_positive",
      sql`coalesce(${t.minTickets}, 1) > 0 and coalesce(${t.minDates}, 1) > 0 and coalesce(${t.maxTicketsPerOrder}, 1) > 0 and coalesce(${t.maxUses}, 1) > 0`,
    ),
    check("discount_period", sql`${t.validFrom} is null or ${t.validUntil} is null or ${t.validFrom} < ${t.validUntil}`),
  ],
);

export const discountTarget = pgTable(
  "discount_target",
  {
    id: id(),
    discountId: uuid("discount_id")
      .notNull()
      .references(() => discount.id, { onDelete: "cascade" }),
    eventId: uuid("event_id").references(() => event.id, { onDelete: "cascade" }),
    subscriptionId: uuid("subscription_id").references(() => subscription.id, { onDelete: "cascade" }),
    ticketTypeId: uuid("ticket_type_id").references(() => ticketType.id, { onDelete: "cascade" }),
  },
  (t) => [
    index("discount_target_discount_idx").on(t.discountId),
    index("discount_target_event_idx").on(t.eventId),
    index("discount_target_subscription_idx").on(t.subscriptionId),
    index("discount_target_ticket_type_idx").on(t.ticketTypeId),
    check("discount_target_one", sql`num_nonnulls(${t.eventId}, ${t.subscriptionId}, ${t.ticketTypeId}) = 1`),
  ],
);

// The discounts an order was placed with: a snapshot, and what `discount.max_uses` counts. How much of it is on which line is
// in `order_line.discount_cents`.
export const orderDiscount = pgTable(
  "order_discount",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    discountId: uuid("discount_id").references(() => discount.id, { onDelete: "set null" }),
    name: jsonb("name").$type<LocalizedText>().notNull(),
    code: text("code"),
    amountCents: integer("amount_cents").notNull(),
  },
  (t) => [
    unique("order_discount_unique").on(t.orderId, t.discountId),
    index("order_discount_discount_idx").on(t.discountId),
    check("order_discount_amount", sql`${t.amountCents} > 0`),
  ],
);
