import { sql } from "drizzle-orm";
import { type AnyPgColumn, check, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { LOCALES, type Locale } from "@/core/locale";
import { user } from "./auth";
import { id } from "./columns";
import { order } from "./order";

export const emailStatus = pgEnum("email_status", ["queued", "sent", "sent_unlogged", "failed"]);

// One row per outgoing mail (design doc 03 §email_log). The mail itself is not stored: it is rendered by
// the worker from the job data, which pg-boss deletes after a day. `preview_data` is that data
// without its secrets (the `token` of a link), so staff can see what was sent; kept 2 years.
export const emailLog = pgTable(
  "email_log",
  {
    id: id(),
    toEmail: text("to_email").notNull(),
    template: text("template").notNull(),
    locale: text("locale").$type<Locale>().notNull(),
    status: emailStatus("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    // What the mail was about: an order, or the account it was for.
    orderId: uuid("order_id").references(() => order.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
    // Sent again by a staff member: the mail it repeats, and who did it (empty: sent by Lidmaat itself).
    resentFromId: uuid("resent_from_id").references((): AnyPgColumn => emailLog.id, { onDelete: "set null" }),
    sentByUserId: uuid("sent_by_user_id").references(() => user.id, { onDelete: "set null" }),
    previewData: jsonb("preview_data").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [
    index("email_log_created_at_idx").on(t.createdAt),
    // Mails still to go or that failed: what an admin looks for.
    index("email_log_status_idx")
      .on(t.status)
      .where(sql`${t.status} <> 'sent'`),
    index("email_log_order_idx")
      .on(t.orderId)
      .where(sql`${t.orderId} is not null`),
    index("email_log_user_idx")
      .on(t.userId)
      .where(sql`${t.userId} is not null`),
    check("email_log_locale", sql`${t.locale} in (${sql.raw(LOCALES.map((l) => `'${l}'`).join(", "))})`),
  ],
);
