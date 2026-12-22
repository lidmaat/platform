import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { clientMessages } from "@/i18n/client-messages";
import { LIDMAAT_ICONS } from "@/modules/organization/request";

// Everything under /dashboard shows Lidmaat's tab icon, not the organization's (src/app/layout.tsx).
export const metadata: Metadata = { icons: LIDMAAT_ICONS };

// The root layout gives the browser only the buyer pages' texts: the dashboard gets all of them.
export default async function DashboardRootLayout({ children }: LayoutProps<"/dashboard">) {
  return <NextIntlClientProvider messages={await clientMessages()}>{children}</NextIntlClientProvider>;
}
