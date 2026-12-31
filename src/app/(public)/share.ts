import type { Metadata } from "next";
import { getLocale } from "next-intl/server";
import type { FileView } from "@/modules/files";
import { organizationName } from "@/modules/organization";
import { getOrganization, getOrganizationLogo } from "@/modules/organization/request";

/** Wide enough for a large preview; the bigger variants are only slower to fetch, and some apps skip a heavy image. */
const PREVIEW_WIDTH = 960;

/** The variant for a preview: the smallest that is wide enough, else the largest there is. */
export const previewImage = (image: FileView): FileView["variants"][number] =>
  image.variants.find((v) => v.width >= PREVIEW_WIDTH) ?? image.variants.at(-1)!;

/**
 * What a chat app, a social network or a search engine shows for a link: the texts and the picture, or the
 * organization's logo without one. `metadataBase` (layout.tsx) makes the addresses complete.
 */
export async function sharePreview(page: { title: string; description: string; path: string; image: FileView | null }): Promise<Metadata> {
  const [org, logo, locale] = await Promise.all([getOrganization(), getOrganizationLogo(), getLocale()]);
  const image = page.image ?? logo;
  const variant = image && previewImage(image);
  return {
    description: page.description,
    openGraph: {
      type: "website",
      title: page.title,
      description: page.description,
      url: page.path,
      ...(org && { siteName: organizationName(org, locale) }),
      ...(variant && {
        images: [{ url: variant.url, width: variant.width, height: Math.round((image.height * variant.width) / image.width) }],
      }),
    },
  };
}
