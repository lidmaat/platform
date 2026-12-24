import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { EVENT_STATUSES, EVENT_VISIBILITIES, type EventSettings, PERFORMANCE_STATUSES, SEAT_STATUSES } from "@/core/events";
import { type LocalizedText } from "@/core/text";
import type { Locale } from "@/core/locale";
import type { RichDoc } from "@/core/rich-text";
import type { NameCardDesign } from "@/core/name-cards";
import { id, timestamps } from "./columns";
import { order } from "./order";
import { file } from "./file";
import { season } from "./season";
import { seat, seatingPlan, seatingPlanVersion } from "./seating-plan";
import { venue } from "./venue";

export const eventStatus = pgEnum("event_status", EVENT_STATUSES);
export const eventVisibility = pgEnum("event_visibility", EVENT_VISIBILITIES);
export const performanceStatus = pgEnum("performance_status", PERFORMANCE_STATUSES);
export const seatStatus = pgEnum("seat_status", SEAT_STATUSES);

// An event with one or more performances (design doc 03 §event). Public URL: /e/<slug>.
export const event = pgTable(
  "event",
  {
    id: id(),
    slug: text("slug").notNull().unique(),
    title: jsonb("title").$type<LocalizedText>().notNull(),
    subtitle: jsonb("subtitle").$type<LocalizedText>().notNull().default({}),
    // Per language a sanitized TipTap document (src/core/rich-text.ts).
    description: jsonb("description").$type<Partial<Record<Locale, RichDoc>>>().notNull().default({}),
    // The uploaded images the description shows, kept in step with it: the file cleanup
    // (src/modules/files) must not remove them.
    descriptionFileIds: uuid("description_file_ids")
      .array()
      .notNull()
      .default(sql`'{}'`),
    imageFileId: uuid("image_file_id").references(() => file.id),
    status: eventStatus("status").notNull().default("draft"),
    // The first time it was published; stays when it goes back to draft.
    publishedAt: timestamp("published_at", { withTimezone: true }),
    visibility: eventVisibility("visibility").notNull().default("public"),
    seasonId: uuid("season_id").references(() => season.id),
    duplicatedFromEventId: uuid("duplicated_from_event_id").references((): AnyPgColumn => event.id, { onDelete: "set null" }),
    salesStartAt: timestamp("sales_start_at", { withTimezone: true }),
    salesEndAt: timestamp("sales_end_at", { withTimezone: true }),
    maxTicketsPerOrder: integer("max_tickets_per_order"),
    settings: jsonb("settings").$type<EventSettings>().notNull().default({}),
    // The name cards for the welcome desk (design doc 05 §7): one design for every date, with its own background.
    nameCard: jsonb("name_card").$type<NameCardDesign>(),
    nameCardFileId: uuid("name_card_file_id").references(() => file.id),
    ...timestamps,
  },
  (t) => [index("event_season_idx").on(t.seasonId)],
);

// Earlier slugs of an event: /e/<old> redirects to the current one, so shared links keep
// working. A slug is unique over event.slug and event_slug.slug together (src/modules/events).
export const eventSlug = pgTable("event_slug", {
  slug: text("slug").primaryKey(),
  eventId: uuid("event_id")
    .notNull()
    .references(() => event.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// One date of an event (design doc 03 §performance). URL: /e/<event>/<slug>, slug = start time.
export const performance = pgTable(
  "performance",
  {
    id: id(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => event.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    doorsOpenAt: timestamp("doors_open_at", { withTimezone: true }),
    venueId: uuid("venue_id").references(() => venue.id),
    // Free seating: how many places can be sold. NULL = unlimited, or none next to a seating plan.
    capacity: integer("capacity"),
    // Numbered seats: the plan chosen, and its frozen copy once the event is
    // published. The copy is what is sold; editing the plan afterwards does not change it.
    seatingPlanId: uuid("seating_plan_id").references(() => seatingPlan.id),
    // A copy of that same plan: a foreign key over both columns (below).
    seatingPlanVersionId: uuid("seating_plan_version_id"),
    label: jsonb("label").$type<LocalizedText>().notNull().default({}),
    /** One of the time slots of a day: sold until it ends, and the door takes the slots of a day together. */
    timeSlot: boolean("time_slot").notNull().default(false),
    status: performanceStatus("status").notNull().default("scheduled"),
    salesStartAt: timestamp("sales_start_at", { withTimezone: true }),
    salesEndAt: timestamp("sales_end_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    unique("performance_event_slug_unique").on(t.eventId, t.slug),
    index("performance_event_starts_idx").on(t.eventId, t.startsAt),
    index("performance_seating_plan_idx").on(t.seatingPlanId),
    foreignKey({
      name: "performance_seating_plan_version_fk",
      columns: [t.seatingPlanId, t.seatingPlanVersionId],
      foreignColumns: [seatingPlanVersion.seatingPlanId, seatingPlanVersion.id],
    }),
    check("performance_version_needs_plan", sql`${t.seatingPlanVersionId} is null or ${t.seatingPlanId} is not null`),
    check("performance_ends_after_start", sql`${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`),
    check("performance_slot_ends", sql`not ${t.timeSlot} or ${t.endsAt} is not null`),
    check("performance_doors_before_start", sql`${t.doorsOpenAt} is null or ${t.doorsOpenAt} <= ${t.startsAt}`),
    check("performance_capacity_positive", sql`${t.capacity} is null or ${t.capacity} > 0`),
  ],
);

// Each seat's status per performance (design doc 03 §performance_seat), made when the plan is
// frozen. A basket holds seats (design doc 02 §2.9); selling them comes with the payments.
export const performanceSeat = pgTable(
  "performance_seat",
  {
    performanceId: uuid("performance_id")
      .notNull()
      .references(() => performance.id, { onDelete: "cascade" }),
    seatId: uuid("seat_id")
      .notNull()
      .references(() => seat.id),
    status: seatStatus("status").notNull().default("available"),
    /** Why a seat is blocked: "techniek", "pers", ... */
    blockReason: text("block_reason"),
    // The order holding or having bought the seat, and until when a basket holds it.
    orderId: uuid("order_id").references(() => order.id),
    holdExpiresAt: timestamp("hold_expires_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    primaryKey({ columns: [t.performanceId, t.seatId] }),
    // With the hold's end, so counting a date's seats by live status (every hold of a sale) reads only the index.
    index("performance_seat_status_idx").on(t.performanceId, t.status, t.holdExpiresAt),
    index("performance_seat_order_idx").on(t.orderId),
    // Seats kept for a renewal (src/core/subscriptions.ts): the job that frees them looks every minute.
    index("performance_seat_renewal_idx")
      .on(t.blockReason)
      .where(sql`${t.blockReason} like 'renewal:%'`),
    // Held or sold = someone's; a basket's hold ends at a time; nothing else has either.
    check("performance_seat_order", sql`(${t.status} in ('held', 'sold')) = (${t.orderId} is not null)`),
    check("performance_seat_hold", sql`(${t.status} = 'held') = (${t.holdExpiresAt} is not null)`),
  ],
);
