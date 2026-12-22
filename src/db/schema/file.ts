import { sql } from "drizzle-orm";
import { check, index, integer, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { FILE_PURPOSES } from "@/core/files";
import { user } from "./auth";
import { id } from "./columns";

export const filePurpose = pgEnum("file_purpose", FILE_PURPOSES);
export const fileVisibility = pgEnum("file_visibility", ["public", "private"]);

// An uploaded file (design doc 03 §file), stored under `storage_key` (src/modules/files/index.ts).
// Images: one WebP per width in `widths`. A file nothing refers to is removed by the
// nightly cleanup (src/modules/files/cleanup.ts), so uploading and attaching are two steps.
export const file = pgTable(
  "file",
  {
    id: id(),
    storageKey: text("storage_key").notNull().unique(),
    purpose: filePurpose("purpose").notNull(),
    visibility: fileVisibility("visibility").notNull().default("public"),
    filename: text("filename").notNull(),
    // Of the upload as received; what is served is always image/webp.
    originalMimeType: text("original_mime_type").notNull(),
    originalSizeBytes: integer("original_size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    // Of the largest variant.
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    widths: integer("widths").array().notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("file_created_at_idx").on(t.createdAt), check("file_has_widths", sql`cardinality(${t.widths}) > 0`)],
);
