import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { Locale } from "@/core/locale";
import { WAITING_STATUSES, type WantedTickets } from "@/core/waiting-list";
import { id, timestamps } from "./columns";
import { performance } from "./event";
import { order } from "./order";

export const waitingStatus = pgEnum("waiting_status", WAITING_STATUSES);

// Who waits for places on a sold-out date, first come first served. An offer is a basket that holds the places for longer
// than usual (`order_id`), so it is paid for, and runs out, like any other (src/modules/waiting-list).
export const waitingListEntry = pgTable(
  "waiting_list_entry",
  {
    id: id(),
    performanceId: uuid("performance_id")
      .notNull()
      .references(() => performance.id, { onDelete: "cascade" }),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    email: text("email").notNull(),
    locale: text("locale").$type<Locale>().notNull(),
    /** How many places. */
    quantity: integer("quantity").notNull(),
    /** Without numbered seats: of which ticket types. Seats get theirs at checkout. */
    tickets: jsonb("tickets").$type<WantedTickets>().notNull().default([]),
    status: waitingStatus("status").notNull().default("waiting"),
    orderId: uuid("order_id").references(() => order.id, { onDelete: "set null" }),
    // The secret of their page: a hash to find it by, and sealed for the mails.
    tokenHash: text("token_hash").notNull().unique(),
    tokenSealed: text("token_sealed").notNull(),
    offeredAt: timestamp("offered_at", { withTimezone: true }),
    // Their tickets could not be offered though there were places (a maximum of the ticket type): they do not keep others out.
    skippedAt: timestamp("skipped_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("waiting_list_performance_idx").on(t.performanceId, t.status, t.createdAt),
    index("waiting_list_order_idx").on(t.orderId),
    uniqueIndex("waiting_list_once")
      .on(t.performanceId, t.email)
      .where(sql`${t.status} in ('waiting', 'offered')`),
    check("waiting_list_quantity", sql`${t.quantity} > 0`),
    check("waiting_list_offer", sql`${t.status} <> 'offered' or ${t.offeredAt} is not null`),
  ],
);
