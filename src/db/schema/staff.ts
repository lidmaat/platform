import { sql } from "drizzle-orm";
import { boolean, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { LocalizedText } from "@/core/text";
import { user } from "./auth";
import { id, timestamps } from "./columns";

// A role of the organization (design doc 05 §6, decided 2026-11-14): a name and the permissions that go with it. The
// starting roles have a `key`; the one with key `admin` has every permission whatever is stored, and cannot be
// changed or removed (src/modules/staff/roles.ts).
export const role = pgTable("role", {
  id: id(),
  key: text("key").unique(),
  name: jsonb("name").$type<LocalizedText>().notNull(),
  permissions: text("permissions")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  ...timestamps,
});

// A login with staff access to the dashboard (a role). Removing the row removes that access; the login stays.
export const staff = pgTable(
  "staff",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => role.id),
    // The one admin no other admin can demote or remove; hands it over to another admin
    // (src/modules/staff/index.ts, decided 2026-11-16). The first admin from /setup. That the owner has the admin
    // role is kept by that code (a check cannot look in the role table).
    isOwner: boolean("is_owner").notNull().default(false),
    // Not used yet: finer-grained rights per person (e.g. only event X), later (design doc 08). Kept so that does not need a
    // data migration.
    permissions: jsonb("permissions"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("staff_one_owner")
      .on(t.isOwner)
      .where(sql`${t.isOwner}`),
  ],
);

export const staffInvite = pgTable(
  "staff_invite",
  {
    id: id(),
    email: text("email").notNull(),
    roleId: uuid("role_id")
      .notNull()
      .references(() => role.id),
    // sha256 of the token in the link; the token itself is never stored.
    tokenHash: text("token_hash").notNull().unique(),
    invitedByUserId: uuid("invited_by_user_id").references(() => user.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index("staff_invite_email_idx").on(sql`lower(${t.email})`), index("staff_invite_invited_by_idx").on(t.invitedByUserId)],
);
