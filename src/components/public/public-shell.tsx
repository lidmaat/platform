import Link from "next/link";
import type { ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { OrganizationLogo, LidmaatLogo } from "@/components/brand/brand";
import { LocaleSwitcher } from "@/components/common/locale-switcher";
import { brandPalette } from "@/core/organization";
import { organizationName } from "@/modules/organization";
import { getBuyerLinks, getOrganization, getOrganizationLogo } from "@/modules/organization/request";

// The frame of the buyer pages: the organization's name and logo on top; how to reach it and "Tickets by Lidmaat" below.
export async function PublicShell({ children }: { children: ReactNode }) {
  const [org, logo, links, locale, t] = await Promise.all([
    getOrganization(),
    getOrganizationLogo(),
    getBuyerLinks(),
    getLocale(),
    getTranslations("public"),
  ]);
  const name = org ? organizationName(org, locale) : "";
  const brand = org?.brandColor ? brandPalette(org.brandColor) : null;
  const pages = [
    { href: links.websiteUrl, text: t("footer.website") },
    { href: links.termsUrl, text: t("footer.terms") },
    { href: links.privacyUrl, text: t("footer.privacy") },
  ].flatMap(({ href, text }) => (href ? [{ href, text }] : []));
  return (
    <>
      {/* The organization's color instead of Lidmaat's petrol (design doc 06 §1), on :root so dialogs and
          other portals get it too. Only hex values from brandPalette: nothing else can end up here. */}
      {brand && <style>{`:root{--brand:${brand.brand};--brand-dark:${brand.dark};--brand-tint:${brand.tint}}`}</style>}
      {/* Keyboard users skip the header (logo, language) on every page. */}
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm font-medium focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:outline-2 focus:outline-ring"
      >
        {t("skipToContent")}
      </a>
      <header className="border-b bg-background">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3">
          <Link href="/" className="flex items-center gap-3 font-semibold text-brand-dark">
            {logo && <OrganizationLogo logo={logo} alt="" sizes="160px" className="max-h-10 w-auto max-w-40" />}
            <span>{name}</span>
          </Link>
          <LocaleSwitcher />
        </div>
      </header>
      {/* tabIndex: so the skip link moves the focus here too, not only the scroll position. */}
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 focus:outline-none">
        {children}
      </main>
      <footer className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-6 text-sm text-muted-foreground">
        {(org?.contactEmail || pages.length > 0) && (
          <ul className="flex flex-wrap gap-x-6 gap-y-2">
            {org?.contactEmail && (
              <li>
                {t("footer.contact")}{" "}
                <a href={`mailto:${org.contactEmail}`} className="underline underline-offset-2">
                  {org.contactEmail}
                </a>
              </li>
            )}
            {/* In a new tab: a buyer in the middle of an order keeps the page with what they typed. */}
            {pages.map(({ href, text }) => (
              <li key={text}>
                <a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                  {text}
                  <span className="sr-only"> {t("checkout.newTab")}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
        <p className="flex items-center gap-2">
          {t("poweredBy")} <LidmaatLogo size="sm" />
        </p>
      </footer>
    </>
  );
}
