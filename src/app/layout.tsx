import type { Metadata } from "next";
import { PRODUCT_NAME } from "@/core/constants";
import localFont from "next/font/local";
import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "next-intl/server";
import { clientMessages, PUBLIC_CLIENT_NAMESPACES } from "@/i18n/client-messages";
import "./globals.css";
import { cn } from "@/lib/utils";
import { getPublicIcons, LIDMAAT_ICONS } from "@/modules/organization/request";

// In the repo, not from Google at build time: an image can be built without the internet, and browsers never contact anyone
// else for them (design doc 06 §4). Latin and latin-ext, from github.com/google/fonts, licenses next to them.
const plexSans = localFont({ src: "./fonts/ibm-plex-sans.woff2", weight: "100 700", variable: "--font-plex-sans" });

const plexMono = localFont({
  // Only the 2FA secret, the backup codes and the color field use it: no preload on every page.
  preload: false,
  src: [
    { path: "./fonts/ibm-plex-mono-400.woff2", weight: "400" },
    { path: "./fonts/ibm-plex-mono-500.woff2", weight: "500" },
  ],
  variable: "--font-plex-mono",
});

const bricolage = localFont({ src: "./fonts/bricolage-grotesque.woff2", weight: "200 800", variable: "--font-bricolage" });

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
