import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { type LocalizedText } from "@/core/text";
import { PASS_SALES, PASS_SCANS, TICKET_PRICINGS, TICKET_VISIBILITIES, type ZonePrices } from "@/core/events";
import { id, timestamps } from "./columns";
import { event, performance } from "./event";
import { subscription } from "./subscription";

export const ticketPricing = pgEnum("ticket_pricing", TICKET_PRICINGS);
export const ticketVisibility = pgEnum("ticket_visibility", TICKET_VISIBILITIES);

export const passScan = pgEnum("pass_scan", PASS_SCANS);
export const passSale = pgEnum("pass_sale", PASS_SALES);

// A ticket type of an event ("tarief", design doc 03 §ticket_type), for all its performances or the chosen ones.
// The price is incl. VAT; the VAT rate comes from the organization's settings and is fixed
// on the order line when sold. Per seating zone another price or "not for sale":
// `zone_prices`, exceptions to this price for all performances.
export const ticketType = pgTable(
  "ticket_type",
  {
    id: id(),
    /** Of an event, or of a subscription: a rate for one seat on all its dates. */
    eventId: uuid("event_id").references(() => event.id, { onDelete: "cascade" }),
    subscriptionId: uuid("subscription_id").references(() => subscription.id, { onDelete: "cascade" }),
    name: jsonb("name").$type<LocalizedText>().notNull(),
    description: jsonb("description").$type<LocalizedText>().notNull().default({}),
    pricing: ticketPricing("pricing").notNull(),
    priceCents: integer("price_cents"),
    zonePrices: jsonb("zone_prices").$type<ZonePrices>().notNull().default({}),
    /** Sold on every date, also those added later; false = only on those in `ticket_type_performance`. */
    allDates: boolean("all_dates").notNull().default(true),
    /** Set = a pass: one ticket for all its (chosen) dates, and how often the door lets it in. */
    passScan: passScan("pass_scan"),
    passSaleUntil: passSale("pass_sale_until").notNull().default("first_date"),
    /** The scanner lets a ticket that is in already in again. */
    reentry: boolean("reentry").notNull().default(false),
    visibility: ticketVisibility("visibility").notNull().default("public"),
    minPerOrder: integer("min_per_order"),
    maxPerOrder: integer("max_per_order"),
    // E.g. at most 20 free tickets per performance. Shared limits over several types: later.
    maxPerPerformance: integer("max_per_performance"),
    requiresAttendeeName: boolean("requires_attendee_name").notNull().default(false),
    /** The buyer may change those names on the order page; staff always may. */
    buyerCanRename: boolean("buyer_can_rename").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    index("ticket_type_event_idx").on(t.eventId, t.sortOrder),
    index("ticket_type_subscription_idx").on(t.subscriptionId, t.sortOrder),
    check("ticket_type_owner", sql`(${t.eventId} is null) <> (${t.subscriptionId} is null)`),
    check(
      "ticket_type_price",
      sql`(${t.pricing} = 'fixed' and ${t.priceCents} > 0) or (${t.pricing} = 'free' and ${t.priceCents} is null)`,
    ),
    check(
      "ticket_type_limits_positive",
      sql`coalesce(${t.minPerOrder}, 1) > 0 and coalesce(${t.maxPerOrder}, 1) > 0 and coalesce(${t.maxPerPerformance}, 1) > 0`,
    ),
    check("ticket_type_pass_dates", sql`${t.passScan} is null or not ${t.allDates}`),
    check("ticket_type_min_max", sql`${t.minPerOrder} is null or ${t.maxPerOrder} is null or ${t.minPerOrder} <= ${t.maxPerOrder}`),
  ],
);

// The dates a ticket type is sold on (only without `all_dates`) and when it gives entry there: "HH:MM" on the
// organization's clocks, so they follow the date when it moves to another day.
export const ticketTypePerformance = pgTable(
  "ticket_type_performance",
  {
    ticketTypeId: uuid("ticket_type_id")
      .notNull()
      .references(() => ticketType.id, { onDelete: "cascade" }),
    performanceId: uuid("performance_id")
      .notNull()
      .references(() => performance.id, { onDelete: "cascade" }),
    entryFrom: text("entry_from"),
    entryUntil: text("entry_until"),
  },
  (t) => [
    primaryKey({ columns: [t.ticketTypeId, t.performanceId] }),
    index("ticket_type_performance_performance_idx").on(t.performanceId),
    check(
      "ticket_type_performance_times",
      sql`coalesce(${t.entryFrom}, '00:00') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and coalesce(${t.entryUntil}, '00:00') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`,
    ),
  ],
);
