import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { CHECK_IN_DIRECTIONS, CHECK_IN_RESULTS, ORDER_CHANNELS, ORDER_LINE_KINDS, ORDER_STATUSES, TICKET_STATUSES } from "@/core/orders";
import { type LocalizedText } from "@/core/text";
import type { Locale } from "@/core/locale";
import { user } from "./auth";
import { id, timestamps } from "./columns";
import { performance } from "./event";
import { extra } from "./extra";
import { seat } from "./seating-plan";
import { subscription } from "./subscription";
import { ticketType } from "./ticket-type";

export const orderStatus = pgEnum("order_status", ORDER_STATUSES);
export const orderChannel = pgEnum("order_channel", ORDER_CHANNELS);
export const orderLineKind = pgEnum("order_line_kind", ORDER_LINE_KINDS);

// A basket and what it becomes (design doc 03 §order). A basket (`cart`) holds seats until `expires_at`;
// the buyer's details come when checking out. The secret link is only stored as a hash.
export const order = pgTable(
  "order",
  {
    id: id(),
    // Given at checkout, not to every basket: 2026-000123.
    number: text("number"),
    status: orderStatus("status").notNull().default("cart"),
    channel: orderChannel("channel").notNull().default("online"),
    buyerFirstName: text("buyer_first_name"),
    buyerLastName: text("buyer_last_name"),
    buyerEmail: text("buyer_email"),
    buyerPhone: text("buyer_phone"),
    locale: text("locale").$type<Locale>().notNull().default("nl"),
    subtotalCents: integer("subtotal_cents").notNull().default(0),
    discountCents: integer("discount_cents").notNull().default(0),
    totalCents: integer("total_cents").notNull().default(0),
    answers: jsonb("answers").$type<Record<string, unknown>>().notNull().default({}),
    accessTokenHash: text("access_token_hash").notNull(),
    // The same secret, sealed (set at checkout): mails sent later, from a payment callback, can then link to the order page.
    accessTokenSealed: text("access_token_sealed"),
    // Until when its seats are held (design doc 02 §2.9).
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    termsAcceptedAt: timestamp("terms_accepted_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    internalNote: text("internal_note"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("order_access_token_hash_unique").on(t.accessTokenHash),
    uniqueIndex("order_number_unique").on(t.number),
    index("order_status_expires_idx").on(t.status, t.expiresAt),
    // The admin search (contains, any case: modules/orders/admin.ts) on number, e-mail and name. Trigram indexes
    // (pg_trgm, created in the migration) so it stays fast with years of orders; the expression is the query's.
    index("order_number_trgm_idx").using("gin", t.number.op("gin_trgm_ops")),
    index("order_buyer_email_trgm_idx").using("gin", t.buyerEmail.op("gin_trgm_ops")),
    index("order_buyer_name_trgm_idx").using("gin", sql`(${t.buyerFirstName} || ' ' || ${t.buyerLastName}) gin_trgm_ops`),
    // A basket has no buyer yet (and neither has one that ran out before checkout), and one cancelled before it was
    // confirmed loses its buyer after a while (modules/orders/retention.ts); every other order has one. An e-mail
    // address is only needed online: at the box office a buyer can take their tickets on paper (design doc 05 §7).
    check(
      "order_buyer_after_cart",
      sql`${t.status} in ('cart', 'expired') or (${t.status} = 'cancelled' and ${t.confirmedAt} is null) or (${t.buyerFirstName} is not null and ${t.buyerLastName} is not null and (${t.buyerEmail} is not null or ${t.channel} <> 'online'))`,
    ),
    check("order_amounts", sql`${t.subtotalCents} >= 0 and ${t.discountCents} >= 0 and ${t.totalCents} >= 0`),
  ],
);

// One seat or a number of places of one ticket type (design doc 03 §order_line). Description, price and
// VAT are snapshots: a later price change does not touch an order.
export const orderLine = pgTable(
  "order_line",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => order.id),
    kind: orderLineKind("kind").notNull().default("ticket"),
    performanceId: uuid("performance_id").references(() => performance.id),
    ticketTypeId: uuid("ticket_type_id").references(() => ticketType.id),
    // Numbered seats: one seat, one line.
    seatId: uuid("seat_id").references(() => seat.id),
    // An extra (kind `product`): no performance, it is for the order's event.
    extraId: uuid("extra_id").references(() => extra.id),
    description: jsonb("description").$type<LocalizedText>().notNull().default({}),
    // How many people it lets in (or how many extras). Places of a family ticket: all of its people, and the unit price is
    // for the whole family.
    quantity: integer("quantity").notNull().default(1),
    unitPriceCents: integer("unit_price_cents").notNull(),
    // Numbered seats of one family ticket have the same one; each line has its share of the price.
    familyId: uuid("family_id"),
    discountCents: integer("discount_cents").notNull().default(0),
    vatRate: numeric("vat_rate", { precision: 5, scale: 2 }),
    totalCents: integer("total_cents").notNull(),
    // Who its tickets are for, one per ticket, until they are made (`ticket.attendee_name`); empty when nobody was asked.
    attendeeNames: jsonb("attendee_names").$type<string[]>().notNull().default([]),
    answers: jsonb("answers").$type<Record<string, unknown>>().notNull().default({}),
    ...timestamps,
  },
  (t) => [
    index("order_line_order_idx").on(t.orderId),
    // With the seat: a hold finds a seat's old line by both, and free places are the lines without a seat.
    index("order_line_performance_seat_idx").on(t.performanceId, t.seatId),
    // The places of a pass are found by its ticket type.
    index("order_line_ticket_type_idx").on(t.ticketTypeId),
    index("order_line_extra_idx").on(t.extraId),
    check("order_line_quantity", sql`${t.quantity} > 0 and (${t.seatId} is null or ${t.quantity} = 1)`),
    check("order_line_amounts", sql`${t.unitPriceCents} >= 0 and ${t.discountCents} >= 0 and ${t.totalCents} >= 0`),
    check("order_line_extra", sql`(${t.kind} = 'product') = (${t.extraId} is not null)`),
    check("order_line_ticket_needs_performance", sql`${t.kind} <> 'ticket' or ${t.performanceId} is not null`),
  ],
);

// Who may keep their seats in the next subscription, and with which link (src/modules/subscriptions/renewals.ts). While they
// have not ordered, the seats are blocked for them (`renewalBlock`).
export const subscriptionRenewal = pgTable(
  "subscription_renewal",
  {
    id: id(),
    // The new subscription, and the order of the one it renews.
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => subscription.id, { onDelete: "cascade" }),
    previousOrderId: uuid("previous_order_id")
      .notNull()
      .references(() => order.id),
    seatKeys: text("seat_keys").array().notNull(),
    // The secret of its link: a hash to find it by, and sealed so staff can send it again.
    tokenHash: text("token_hash").notNull().unique(),
    tokenSealed: text("token_sealed").notNull(),
    // The last basket or order made with the link.
    orderId: uuid("order_id").references(() => order.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    unique("subscription_renewal_order_unique").on(t.subscriptionId, t.previousOrderId),
    index("subscription_renewal_previous_idx").on(t.previousOrderId),
    index("subscription_renewal_order_idx").on(t.orderId),
  ],
);

// Counters for readable, running numbers: order numbers now, invoice numbers later (they must not skip).
export const sequenceCounter = pgTable("sequence_counter", {
  name: text("name").primaryKey(),
  value: integer("value").notNull().default(0),
});

export const ticketStatus = pgEnum("ticket_status", TICKET_STATUSES);

// The proof of entry: one per person or seat (design doc 03 §ticket). Made when an order is confirmed.
export const ticket = pgTable(
  "ticket",
  {
    id: id(),
    orderLineId: uuid("order_line_id")
      .notNull()
      .references(() => orderLine.id),
    performanceId: uuid("performance_id")
      .notNull()
      .references(() => performance.id),
    ticketTypeId: uuid("ticket_type_id")
      .notNull()
      .references(() => ticketType.id),
    seatId: uuid("seat_id").references(() => seat.id),
    attendeeName: text("attendee_name"),
    // The tickets of one family ticket have the same one: they are only cancelled together.
    familyId: uuid("family_id"),
    status: ticketStatus("status").notNull().default("valid"),
    // Unguessable; the signed code for the QR comes with the PDF (design doc 02 §2.12).
    code: text("code").notNull(),
    firstCheckedInAt: timestamp("first_checked_in_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("ticket_code_unique").on(t.code),
    index("ticket_order_line_idx").on(t.orderLineId),
    index("ticket_performance_idx").on(t.performanceId),
    index("ticket_ticket_type_idx").on(t.ticketTypeId),
    // The safety net against a seat sold twice (design doc 03 §10, invariant 1).
    uniqueIndex("ticket_seat_valid_unique")
      .on(t.performanceId, t.seatId)
      .where(sql`${t.seatId} is not null and ${t.status} = 'valid'`),
  ],
);

// One bought extra, with its own code to hand it out with. Made when the order is confirmed, like a ticket.
export const extraItem = pgTable(
  "extra_item",
  {
    id: id(),
    orderLineId: uuid("order_line_id")
      .notNull()
      .references(() => orderLine.id),
    status: ticketStatus("status").notNull().default("valid"),
    code: text("code").notNull().unique(),
    handedOutAt: timestamp("handed_out_at", { withTimezone: true }),
    handedOutByUserId: uuid("handed_out_by_user_id").references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("extra_item_order_line_idx").on(t.orderLineId)],
);

export const checkInResult = pgEnum("check_in_result", CHECK_IN_RESULTS);
export const checkInDirection = pgEnum("check_in_direction", CHECK_IN_DIRECTIONS);

// Every scan at the door, kept whatever the outcome (design doc 03 §7, design doc 12 M5.1). `ticket.first_checked_in_at`
// is the derived column for a quick "already in?"; this table is the record.
export const checkIn = pgTable(
  "check_in",
  {
    // Generated on the scanning device, not by the database (offline first, design doc 03 §7).
    id: uuid("id").primaryKey(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => ticket.id),
    performanceId: uuid("performance_id")
      .notNull()
      .references(() => performance.id),
    // v1: always the scanning staff member (a shared scanner device comes later).
    userId: uuid("user_id").references(() => user.id),
    // The clock of the device that scanned; `synced_at` is the server's clock when the row arrived.
    scannedAt: timestamp("scanned_at", { withTimezone: true }).notNull(),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
    result: checkInResult("result").notNull(),
    direction: checkInDirection("direction").notNull().default("in"),
  },
  (t) => [index("check_in_performance_idx").on(t.performanceId), index("check_in_ticket_idx").on(t.ticketId)],
);
