import { sql } from "drizzle-orm";
import { boolean, check, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { type LocalizedText } from "@/core/text";
import type { VatRate } from "@/core/money";
import { LOCALES, type Locale } from "@/core/locale";
import { LEGAL_FORMS, type LegalForm, type OrganizationAddress } from "@/core/organization";
import { id, timestamps } from "./columns";
import { file } from "./file";

/** 'nl', 'en' — for a CHECK; the values are constants of the code, never input. */
const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", ");

export type OrganizationSettings = {
  /** How long seats stay held after the first click, in minutes. */
  seatHoldMinutes?: number;
  /** VAT rate (%) of new sales when the organization is liable for VAT; default 6. */
  defaultVatRate?: VatRate;
};

// Exactly one row (the one table whose primary key is not a uuidv7: a boolean that is always
// true, so a second insert fails and setup cannot run twice): the non-profit this instance belongs to (design doc 03 §2).
export const organization = pgTable(
  "organization",
  {
    id: boolean("id").primaryKey().default(true),
    name: text("name").notNull(),
    displayName: jsonb("display_name").$type<LocalizedText>().notNull().default({}),
    legalForm: text("legal_form").$type<LegalForm>(),
    enterpriseNumber: text("enterprise_number"),
    vatNumber: text("vat_number"),
    vatLiable: boolean("vat_liable").notNull().default(false),
    address: jsonb("address").$type<OrganizationAddress>(),
    defaultLocale: text("default_locale").$type<Locale>().notNull().default("nl"),
    enabledLocales: text("enabled_locales")
      .array()
      .$type<Locale[]>()
      .notNull()
      .default(sql`'{nl,en}'`),
    timezone: text("timezone").notNull().default("Europe/Brussels"),
    // Not read yet: money is in euro until the shop (M3) needs another currency.
    currency: text("currency").notNull().default("EUR"),
    brandColor: text("brand_color"),
    logoFileId: uuid("logo_file_id").references(() => file.id),
    // Browser tab icon on the public pages; the dark one for dark mode (optional).
    iconFileId: uuid("icon_file_id").references(() => file.id),
    iconDarkFileId: uuid("icon_dark_file_id").references(() => file.id),
    websiteUrl: text("website_url"),
    // Replies to the mails go here (src/modules/mail/worker.ts), and the public pages show it; null = the mails do not ask for one.
    contactEmail: text("contact_email"),
    // The organization's terms of sale and privacy statement, linked from the checkout.
    termsUrl: text("terms_url"),
    privacyUrl: text("privacy_url"),
    // Not read yet: room for organization-wide switches that come with later milestones.
    settings: jsonb("settings").$type<OrganizationSettings>().notNull().default({}),
    ...timestamps,
  },
  (t) => [
    check("organization_singleton", sql`${t.id} = true`),
    // What the API checks (zod), kept by the database too: a script or a later change cannot
    // store a language or a form the code does not know.
    check("organization_default_locale", sql`${t.defaultLocale} in (${sql.raw(list(LOCALES))})`),
    check(
      "organization_enabled_locales",
      sql`${t.enabledLocales} <@ array[${sql.raw(list(LOCALES))}] and ${t.defaultLocale} = any(${t.enabledLocales})`,
    ),
    check("organization_legal_form", sql`${t.legalForm} is null or ${t.legalForm} in (${sql.raw(list(LEGAL_FORMS))})`),
    check("organization_brand_color", sql`${t.brandColor} is null or ${t.brandColor} ~ '^#[0-9a-f]{6}$'`),
  ],
);

export const domainSource = pgEnum("domain_source", ["initial", "custom"]);
export const domainStatus = pgEnum("domain_status", ["pending_dns", "active", "error"]);

// Hostnames this instance answers on; one primary, the rest redirect to it. Nothing reads or
// writes this table yet: the domain management of the admin (design doc 02 §2.18) uses it.
export const domain = pgTable(
  "domain",
  {
    id: id(),
    hostname: text("hostname").notNull(),
    isPrimary: boolean("is_primary").notNull().default(false),
    source: domainSource("source").notNull(),
    status: domainStatus("status").notNull().default("pending_dns"),
    verificationToken: text("verification_token"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastError: text("last_error"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("domain_hostname_unique").on(sql`lower(${t.hostname})`),
    uniqueIndex("domain_one_primary")
      .on(t.isPrimary)
      .where(sql`${t.isPrimary}`),
  ],
);

// One-time setup codes printed to the log before setup (src/modules/setup). Only their sha256: a
// code printed by one web process works on every other one too. Emptied
// when setup completes.
export const setupCode = pgTable("setup_code", {
  codeHash: text("code_hash").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
