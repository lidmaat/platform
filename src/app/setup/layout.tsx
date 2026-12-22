import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { clientMessages } from "@/i18n/client-messages";

// Not a buyer page: every text, like /dashboard (src/i18n/client-messages.ts).
export default async function Layout({ children }: { children: ReactNode }) {
  return <NextIntlClientProvider messages={await clientMessages()}>{children}</NextIntlClientProvider>;
}
