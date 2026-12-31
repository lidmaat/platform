import { type LocalizedText, resolveText } from "@/core/text";
import { type Locale, DEFAULT_LOCALE, DEFAULT_TIMEZONE, offeredLocales } from "@/core/locale";
import { PRODUCT_NAME } from "@/core/constants";
import { db, type Reader } from "@/db";
import { organization } from "@/db/schema";

// The one way to read who the organization is (name, languages, time zone). The settings page
// reads the whole row (./settings.ts); pages that need it more than once per request use the
// cached readers of ./request.ts. This module has no React or Next.js in it, so the mail
// worker and the domain modules can use it.

export type OrganizationBasics = {
  name: string;
  displayName: LocalizedText;
  defaultLocale: Locale;
  /** Always includes the default; in the order of LOCALES. */
  enabledLocales: Locale[];
  timezone: string;
  /** #rrggbb, or null for Lidmaat's own petrol. */
  brandColor: string | null;
  /** Where replies to the mails go, shown on the public pages. */
  contactEmail: string | null;
};

/** The organization of this instance, or null before setup. */
export async function getOrganization(q: Reader = db()): Promise<OrganizationBasics | null> {
  const [org] = await q
    .select({
      name: organization.name,
      displayName: organization.displayName,
      defaultLocale: organization.defaultLocale,
      enabled: organization.enabledLocales,
      timezone: organization.timezone,
      brandColor: organization.brandColor,
      contactEmail: organization.contactEmail,
    })
    .from(organization)
    .limit(1);
  if (!org) return null;
  const { enabled, ...rest } = org;
  return { ...rest, enabledLocales: offeredLocales(org.defaultLocale, enabled) };
}

/** Languages and time zone to work with: the organization's, or the defaults before setup. */
export async function getRegional(q: Reader = db()): Promise<{ defaultLocale: Locale; enabledLocales: Locale[]; timezone: string }> {
  const org = await getOrganization(q);
  return org ?? { defaultLocale: DEFAULT_LOCALE, enabledLocales: offeredLocales(DEFAULT_LOCALE), timezone: DEFAULT_TIMEZONE };
}

/** The name to show for a possibly missing organization: Lidmaat itself before setup. */
export function displayName(org: Pick<OrganizationBasics, "name" | "displayName" | "defaultLocale"> | null, locale: Locale): string {
  return org ? organizationName(org, locale) : PRODUCT_NAME;
}

/** The name to show: the display name in this language, else the legal name. */
export function organizationName(org: Pick<OrganizationBasics, "name" | "displayName" | "defaultLocale">, locale: Locale): string {
  return resolveText(org.displayName, locale, org.defaultLocale) || org.name;
}
