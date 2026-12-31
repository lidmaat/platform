import type { Metadata } from "next";
import { getLocale } from "next-intl/server";
import type { ReactNode } from "react";
import { PublicShell } from "@/components/public/public-shell";
import { PRODUCT_NAME } from "@/core/constants";
import { env } from "@/env";
import { organizationName } from "@/modules/organization";
import { getOrganization } from "@/modules/organization/request";

// A buyer knows the organization, not Lidmaat: its name ends the title of every page.
export async function generateMetadata(): Promise<Metadata> {
  const org = await getOrganization();
  const name = org ? organizationName(org, await getLocale()) : PRODUCT_NAME;
  // The addresses in a link preview must be complete.
  return { metadataBase: new URL(env().APP_URL), title: { default: name, template: `%s · ${name}` } };
}

// The buyer pages (home, events, the order page, paying) share one frame: the organization on top,
// "Tickets by Lidmaat" below. In a layout, so a page that is loading or failed shows inside it too.
export default function PublicLayout({ children }: { children: ReactNode }) {
  return <PublicShell>{children}</PublicShell>;
}
