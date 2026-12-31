import { eq, inArray } from "drizzle-orm";
import type { Metadata } from "next";
import { connection } from "next/server";
import { cache } from "react";
import { db } from "@/db";
import { file, organization } from "@/db/schema";
import { type FileView, toFileView } from "@/modules/files/view";
import { getOrganization as readOrganization, getRegional as readRegional } from "./index";

// What pages read about the organization, once per request (React cache). Only for code that
// runs while rendering; everything else uses ./index.ts.

export const getOrganization = cache(() => readOrganization());

/**
 * The languages the organization offers, its default and its time zone (for dates).
 * Before setup (no organization yet) every language is available, with Dutch as default.
 */
export const getLocaleSettings = cache(async () => {
  // Request-time only: without this, prerendering at build time would query the database.
  await connection();
  const { defaultLocale, enabledLocales, timezone } = await readRegional();
  return { enabled: enabledLocales, fallback: defaultLocale, timeZone: timezone };
});

/** Tab icon of the Lidmaat admin (and of the public pages while the organization has none). */
export const LIDMAAT_ICONS: Metadata["icons"] = { icon: [{ url: "/brand/lidmaat-icon.svg", type: "image/svg+xml" }] };

type IconLink = { url: string; sizes: string; type: string; media?: string };

/** The organization's tab icons for the public pages, or Lidmaat's. */
export const getPublicIcons = cache(async (): Promise<Metadata["icons"]> => {
  const [org] = await db().select({ icon: organization.iconFileId, dark: organization.iconDarkFileId }).from(organization).limit(1);
  if (!org?.icon) return LIDMAAT_ICONS;
  const files = await db()
    .select()
    .from(file)
    .where(
      inArray(
        file.id,
        [org.icon, org.dark].filter((id) => id !== null),
      ),
    );
  const icon = files.find((f) => f.id === org.icon);
  if (!icon) return LIDMAAT_ICONS;
  const dark = files.find((f) => f.id === org.dark);

  const links = (view: FileView, media?: string): IconLink[] =>
    view.variants
      .filter((v) => v.width === 32 || v.width === 192)
      .map((v) => ({ url: v.url, sizes: `${v.width}x${v.width}`, type: "image/png", ...(media ? { media } : {}) }));
  const light = toFileView(icon);
  const apple = light.variants.find((v) => v.width === 180);
  return {
    // Without a media query first; browsers that understand it take the dark one in dark mode.
    icon: [...links(light), ...(dark ? links(toFileView(dark), "(prefers-color-scheme: dark)") : [])],
    apple: apple ? [{ url: apple.url, sizes: "180x180", type: "image/png" }] : [],
  };
});

/** The organization's logo, or null. */
export const getOrganizationLogo = cache(async (): Promise<FileView | null> => {
  const [row] = await db().select({ file }).from(organization).innerJoin(file, eq(file.id, organization.logoFileId)).limit(1);
  return row ? toFileView(row.file) : null;
});

/** The organization's own pages a buyer may need: its website, the terms of sale and the privacy statement (null: not set). */
export const getBuyerLinks = cache(async (): Promise<{ websiteUrl: string | null; termsUrl: string | null; privacyUrl: string | null }> => {
  const [row] = await db()
    .select({ websiteUrl: organization.websiteUrl, termsUrl: organization.termsUrl, privacyUrl: organization.privacyUrl })
    .from(organization)
    .limit(1);
  return row ?? { websiteUrl: null, termsUrl: null, privacyUrl: null };
});
