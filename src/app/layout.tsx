import type { Metadata } from "next";
import { PRODUCT_NAME } from "@/core/constants";
import { Bricolage_Grotesque, IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "next-intl/server";
import { clientMessages, PUBLIC_CLIENT_NAMESPACES } from "@/i18n/client-messages";
import "./globals.css";
import { cn } from "@/lib/utils";
import { getPublicIcons, LIDMAAT_ICONS } from "@/modules/organization/request";

// next/font downloads the files at build time and serves them from our own domain:
// browsers never contact Google (design doc 06 §4).
const plexSans = IBM_Plex_Sans({ subsets: ["latin", "latin-ext"], variable: "--font-plex-sans" });

const plexMono = IBM_Plex_Mono({
  // Only the 2FA secret, the backup codes and the color field use it: no preload on every page.
  preload: false,
  subsets: ["latin", "latin-ext"],
  weight: ["400", "500"],
  variable: "--font-plex-mono",
});

const bricolage = Bricolage_Grotesque({
  subsets: ["latin", "latin-ext"],
  axes: ["opsz"],
  variable: "--font-bricolage",
});

// Public pages get the organization's tab icon; /dashboard and /setup set Lidmaat's
// (file-based icons like app/icon.svg would win over both, so there are none).
export async function generateMetadata(): Promise<Metadata> {
  return {
    title: { default: PRODUCT_NAME, template: `%s · ${PRODUCT_NAME}` },
    // A missing icon must never break a page.
    icons: await getPublicIcons().catch(() => LIDMAAT_ICONS),
  };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const locale = await getLocale();
  const messages = await clientMessages(PUBLIC_CLIENT_NAMESPACES);
  return (
    <html lang={locale} className={cn("h-full antialiased", plexSans.variable, plexMono.variable, bricolage.variable)}>
      <body className="min-h-full flex flex-col">
        {/* Only what buyer pages need (src/i18n/client-messages.ts); /dashboard adds the rest. */}
        <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
