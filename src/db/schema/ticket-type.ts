import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgEnum, pgTable, uuid } from "drizzle-orm/pg-core";
import { type LocalizedText } from "@/core/text";
import { TICKET_PRICINGS, TICKET_VISIBILITIES, type ZonePrices } from "@/core/events";
import { id, timestamps } from "./columns";
import { event } from "./event";

export const ticketPricing = pgEnum("ticket_pricing", TICKET_PRICINGS);
export const ticketVisibility = pgEnum("ticket_visibility", TICKET_VISIBILITIES);

// A ticket type of an event ("tarief", design doc 03 §ticket_type), for all its performances.
// The price is incl. VAT; the VAT rate comes from the organization's settings and is fixed
// on the order line when sold. Per seating zone another price or "not for sale":
// `zone_prices`, exceptions to this price for all performances.
export const ticketType = pgTable(
  "ticket_type",
  {
    id: id(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => event.id, { onDelete: "cascade" }),
    name: jsonb("name").$type<LocalizedText>().notNull(),
    description: jsonb("description").$type<LocalizedText>().notNull().default({}),
    pricing: ticketPricing("pricing").notNull(),
    priceCents: integer("price_cents"),
    zonePrices: jsonb("zone_prices").$type<ZonePrices>().notNull().default({}),
    visibility: ticketVisibility("visibility").notNull().default("public"),
    minPerOrder: integer("min_per_order"),
    maxPerOrder: integer("max_per_order"),
    // E.g. at most 20 free tickets per performance. Shared limits over several types: later.
    maxPerPerformance: integer("max_per_performance"),
    requiresAttendeeName: boolean("requires_attendee_name").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    index("ticket_type_event_idx").on(t.eventId, t.sortOrder),
    check(
      "ticket_type_price",
      sql`(${t.pricing} = 'fixed' and ${t.priceCents} > 0) or (${t.pricing} = 'free' and ${t.priceCents} is null)`,
    ),
    check(
      "ticket_type_limits_positive",
      sql`coalesce(${t.minPerOrder}, 1) > 0 and coalesce(${t.maxPerOrder}, 1) > 0 and coalesce(${t.maxPerPerformance}, 1) > 0`,
    ),
    check("ticket_type_min_max", sql`${t.minPerOrder} is null or ${t.maxPerOrder} is null or ${t.minPerOrder} <= ${t.maxPerOrder}`),
  ],
);
