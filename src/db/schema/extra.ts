import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, uuid } from "drizzle-orm/pg-core";
import { type LocalizedText } from "@/core/text";
import { id, timestamps } from "./columns";
import { event } from "./event";

// Something sold next to the tickets of an event ("extra"): a drink, a programme. An order line of kind `product` for each.
export const extra = pgTable(
  "extra",
  {
    id: id(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => event.id, { onDelete: "cascade" }),
    name: jsonb("name").$type<LocalizedText>().notNull(),
    description: jsonb("description").$type<LocalizedText>().notNull().default({}),
    priceCents: integer("price_cents").notNull(),
    /** How many there are for the whole event; null = unlimited. */
    stock: integer("stock"),
    maxPerOrder: integer("max_per_order"),
    active: boolean("active").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    index("extra_event_idx").on(t.eventId),
    check("extra_price", sql`${t.priceCents} >= 0`),
    check("extra_limits", sql`coalesce(${t.stock}, 0) >= 0 and coalesce(${t.maxPerOrder}, 1) > 0`),
  ],
);
