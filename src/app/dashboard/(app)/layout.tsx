import { ShieldAlertIcon } from "lucide-react";
import Link from "next/link";
import { DismissibleReminder, HideOnPath } from "@/components/dashboard/reminders";
import { getLocale, getTranslations } from "next-intl/server";
import { ROUTES } from "@/core/constants";
import { recommendsTwoFactor, can } from "@/core/security/permissions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { SIDEBAR_COOKIE_NAME } from "@/lib/utils";
import { cookies } from "next/headers";
import { requireUserPage } from "@/modules/auth/session";
import { AppSidebar } from "@/components/dashboard/app-sidebar";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { getLocaleSettings, getOrganization, getOrganizationLogo } from "@/modules/organization/request";
import { displayName } from "@/modules/organization";
import { env } from "@/env";
import { newerRelease } from "@/modules/updates";

// The frame of the dashboard, for everyone who signs in (design doc 14 §4): staff, and later members and parents. The
// layout only shows the frame; every page still checks access itself (requireStaffPage or requireUserPage). Whoever
// manages accounts or settings and has no 2FA yet sees a reminder on every page (advised, not forced).
const REMINDER_COOKIE = "lidmaat_2fa_reminder_hidden";

export default async function DashboardLayout({ children }: LayoutProps<"/dashboard">) {
  const { user, role, twoFactorEnabled } = await requireUserPage();
  const [org, logo, locale, { enabled }, cookieStore, t, reminder] = await Promise.all([
    getOrganization(),
    getOrganizationLogo(),
    getLocale(),
    getLocaleSettings(),
    cookies(),
    getTranslations("dashboardNav"),
    getTranslations("twoFactorReminder"),
  ]);
  // Remember whether the sidebar was collapsed (cookie set by the shadcn sidebar).
  const sidebarOpen = cookieStore.get(SIDEBAR_COOKIE_NAME)?.value !== "false";

  // Only who runs the installation sees a newer version (images are pinned, nothing updates by itself).
  const newer = role && can(role, "settings.manage") ? newerRelease() : null;
  return (
    <SidebarProvider defaultOpen={sidebarOpen}>
      {/* Keyboard users skip the sidebar. */}
      <a
        href="#content"
        className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm font-medium focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:outline-2 focus:outline-ring"
      >
        {t("skipToContent")}
      </a>
      <AppSidebar
        version={env().APP_VERSION}
        update={newer ? { version: newer, dashboard: env().DASHBOARD_ORIGIN ?? null } : null}
        organizationName={displayName(org, locale)}
        logo={logo}
        user={{ name: user.name, email: user.email }}
        role={role}
        locales={enabled}
        locale={locale}
      />
      <SidebarInset>
        <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur">
          <SidebarTrigger className="-ml-1" aria-label={t("toggle")} title={t("toggle")} />
          {/* The sidebar, which has the name, is closed on a phone. */}
          <span className="truncate text-sm font-semibold md:hidden">{displayName(org, locale)}</span>
        </header>
        {/* A page with data-wide (the seating plan editor) gets the full width. */}
        <div
          id="content"
          tabIndex={-1}
          className="mx-auto w-full max-w-5xl flex-1 focus:outline-none px-4 py-8 has-[[data-wide]]:max-w-none md:px-8"
        >
          {/* Advice, not an error (2FA is not forced): amber, and not at the door, where it would push the camera down. */}
          {role && recommendsTwoFactor(role) && !twoFactorEnabled && !cookieStore.has(REMINDER_COOKIE) && (
            <HideOnPath path={ROUTES.scan}>
              <DismissibleReminder cookie={REMINDER_COOKIE} label={reminder("dismiss")}>
                <Alert variant="warning" className="mb-8 pr-12">
                  <ShieldAlertIcon />
                  <AlertTitle>{reminder("title")}</AlertTitle>
                  <AlertDescription>
                    {reminder("description")}{" "}
                    <Link href={ROUTES.account} className="font-medium underline underline-offset-3">
                      {reminder("action")}
                    </Link>
                  </AlertDescription>
                </Alert>
              </DismissibleReminder>
            </HideOnPath>
          )}
          {children}
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
