"use client";

import {
  BadgePercentIcon,
  ChevronsUpDownIcon,
  DramaIcon,
  LanguagesIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  MapPinIcon,
  QrCodeIcon,
  SettingsIcon,
  TicketIcon,
  UserCogIcon,
  type LucideIcon,
  BanknoteIcon,
  ArmchairIcon,
  ArrowUpCircleIcon,
} from "lucide-react";
import { type Messages, useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ROUTES } from "@/core/constants";
import { OrganizationLogo, LidmaatIcon } from "@/components/brand/brand";
import { LocaleRadioGroup } from "@/components/common/locale";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { type Locale } from "@/core/locale";
import { resolveText } from "@/core/text";
import { can, type Permission, type StaffRole } from "@/core/security/permissions";
import { type FileView } from "@/modules/files";
import { settingsTabsFor } from "./settings-tabs";
import { apiRequest } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { LinkSpinner } from "@/components/common/link-spinner";
import { authClient } from "@/lib/auth-client";

type NavItem = {
  href: string;
  label: keyof Messages["dashboardNav"];
  icon: LucideIcon;
  /** Shown only with this permission (so only to staff); the page itself still checks it. */
  permission?: Permission;
};

// One menu for everyone who signs in (design doc 14 §4): it shows what you may see and nothing else. By category (vertical
// slices): the overview, then one group per part of Lidmaat (Tickets now, members
// later), and Settings at the bottom; your account is in the menu under your name. A group without an item you may
// see does not show. The menu only hides: every page and API route checks access itself.
const SECTIONS: { label?: keyof Messages["dashboardNav"]; items: NavItem[] }[] = [
  { items: [{ href: ROUTES.dashboard, label: "overview", icon: LayoutDashboardIcon }] },
  {
    label: "tickets",
    items: [
      { href: ROUTES.events, label: "events", icon: DramaIcon, permission: "orders.view" },
      { href: ROUTES.subscriptions, label: "subscriptions", icon: ArmchairIcon, permission: "orders.view" },
      { href: ROUTES.discounts, label: "discounts", icon: BadgePercentIcon, permission: "events.manage" },
      { href: ROUTES.orders, label: "orders", icon: TicketIcon, permission: "orders.view" },
      { href: ROUTES.kassa, label: "kassa", icon: BanknoteIcon, permission: "orders.create" },
      { href: ROUTES.scan, label: "scan", icon: QrCodeIcon, permission: "tickets.scan" },
      { href: ROUTES.venues, label: "venues", icon: MapPinIcon, permission: "venues.manage" },
    ],
  },
];

export function AppSidebar({
  organizationName,
  logo,
  user,
  role,
  locales,
  locale,
  version,
  update,
}: {
  organizationName: string;
  logo: FileView | null;
  user: { name: string; email: string };
  role: StaffRole | null;
  locales: readonly Locale[];
  locale: Locale;
  version: string;
  update: AvailableUpdate | null;
}) {
  const t = useTranslations("dashboardNav");
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const visible = (item: NavItem) => !item.permission || (!!role && can(role, item.permission));
  const sections = SECTIONS.map((s) => ({ ...s, items: s.items.filter(visible) })).filter((s) => s.items.length > 0);
  // Settings opens on the first tab this role may see (the board: the audit trail).
  const settingsHref = role ? settingsTabsFor(role)[0]?.href : undefined;
  const isActive = (href: string) =>
    href === ROUTES.dashboard ? pathname === ROUTES.dashboard : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" render={<Link href={ROUTES.dashboard} onClick={() => setOpenMobile(false)} />}>
              {logo ? (
                <span className="flex size-8 shrink-0 items-center justify-center">
                  <OrganizationLogo logo={logo} alt="" sizes="32px" className="max-h-8 w-auto max-w-8" />
                </span>
              ) : (
                <LidmaatIcon className="size-8" />
              )}
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="truncate font-heading font-semibold">{organizationName}</span>
                <span className="truncate text-xs text-sidebar-foreground/70">Lidmaat</span>
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {sections.map((section, i) => (
          <SidebarGroup key={section.label ?? i}>
            {section.label && <SidebarGroupLabel>{t(section.label)}</SidebarGroupLabel>}
            <SidebarGroupContent>
              <SidebarMenu>
                {section.items.map((item) => (
                  <NavLink key={item.href} item={item} active={isActive(item.href)} />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
        {settingsHref && (
          <SidebarGroup className="mt-auto">
            <SidebarGroupContent>
              <SidebarMenu>
                <NavLink item={{ href: settingsHref, label: "settings", icon: SettingsIcon }} active={isActive(ROUTES.settings)} />
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter>
        <VersionFooter current={version} update={update} />
        <UserMenu user={user} role={role} locales={locales} locale={locale} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  // Characters, not UTF-16 units: an emoji or a letter with a combined accent stays whole.
  const first = (part: string | undefined) => Array.from(part ?? "")[0] ?? "";
  return (first(parts[0]) + (parts.length > 1 ? first(parts.at(-1)) : "")).toUpperCase();
}

function UserMenu({
  user,
  role,
  locales,
  locale,
}: {
  user: { name: string; email: string };
  role: StaffRole | null;
  locales: readonly Locale[];
  locale: Locale;
}) {
  const t = useTranslations("userMenu");
  const tCommon = useTranslations("common");
  const signOut = useSignOut();
  const { isMobile, setOpenMobile } = useSidebar();

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                // No aria-label: the accessible name comes from the visible name and role (WCAG 2.5.3).
                className="data-popup-open:bg-sidebar-accent data-popup-open:text-sidebar-accent-foreground"
              />
            }
          >
            <Avatar className="size-8 rounded-lg">
              <AvatarFallback className="rounded-lg bg-brand-tint text-brand-dark">{initials(user.name)}</AvatarFallback>
            </Avatar>
            <span className="flex min-w-0 flex-1 flex-col text-left leading-tight">
              <span className="truncate font-medium">{user.name}</span>
              {role && <span className="truncate text-xs text-sidebar-foreground/70">{resolveText(role.name, locale, locale)}</span>}
            </span>
            <ChevronsUpDownIcon className="ml-auto" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side={isMobile ? "bottom" : "right"} align="end" sideOffset={4} className="w-56">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="flex flex-col">
                <span className="truncate font-medium text-foreground">{user.name}</span>
                <span className="truncate font-normal">{user.email}</span>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem render={<Link href={ROUTES.account} onClick={() => setOpenMobile(false)} />}>
              <UserCogIcon />
              {t("account")}
            </DropdownMenuItem>
            {locales.length > 1 && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <LanguagesIcon />
                  {tCommon("language")}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <LocaleRadioGroup
                    locales={locales}
                    current={locale}
                    // Also the language of the mails this person gets (user.locale).
                    onChange={async (l) => {
                      // The cookie already switched the page; this is the language mails use.
                      const result = await apiRequest("PATCH", "/me", { body: { locale: l } });
                      if (!result.ok) reportError(new Error(`language not saved: ${result.problem.code}`));
                    }}
                  />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={signOut}>
              <LogOutIcon />
              {tCommon("signOut")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function NavLink({ item, active }: { item: NavItem; active: boolean }) {
  const t = useTranslations("dashboardNav");
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={active}
        tooltip={t(item.label)}
        render={<Link href={item.href} aria-current={active ? "page" : undefined} />}
        onClick={() => setOpenMobile(false)}
      >
        <LinkSpinner icon={item.icon} />
        <span>{t(item.label)}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/** A newer version to tell the administrator about. `dashboard`: the address of the dashboard that hosts this instance (ADR-014). */
export type AvailableUpdate = { version: string; dashboard: string | null };

/** The version this instance runs, for everyone; for an administrator also a newer one and how to get it. */
function VersionFooter({ current, update }: { current: string; update: AvailableUpdate | null }) {
  const t = useTranslations("versionFooter");
  return (
    <SidebarMenu>
      {update && (
        <SidebarMenuItem>
          <Dialog>
            <DialogTrigger render={<SidebarMenuButton className="text-brand-dark" />}>
              <ArrowUpCircleIcon aria-hidden />
              <span>{t("badge", { version: update.version })}</span>
            </DialogTrigger>
            <DialogContent className="sm:max-w-lg">
              <DialogHeader>
                <DialogTitle>{t("title", { version: update.version })}</DialogTitle>
                <DialogDescription>
                  {t("running", { current })}{" "}
                  <a href={`https://github.com/lidmaat/platform/releases/tag/v${update.version}`} target="_blank" rel="noreferrer">
                    {t("notes")}
                  </a>
                </DialogDescription>
              </DialogHeader>
              {update.dashboard ? (
                <p>{t("hosted")}</p>
              ) : (
                <ol className="grid list-decimal gap-3 pl-5">
                  <li>
                    {t("stepBackup")}
                    <pre className="mt-1 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs select-all">
                      docker compose -f compose.prod.yaml restart backup && docker compose -f compose.prod.yaml logs -f --since 1m backup
                    </pre>
                  </li>
                  <li>
                    {t("stepFiles")}
                    <pre className="mt-1 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs select-all">
                      git fetch --tags && git checkout v{update.version}
                    </pre>
                  </li>
                  <li>
                    {t("stepVersion")}
                    <pre className="mt-1 rounded-md bg-muted px-3 py-2 font-mono text-xs select-all">LIDMAAT_VERSION={update.version}</pre>
                  </li>
                  <li>
                    {t("stepPull")}
                    <pre className="mt-1 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs select-all">
                      docker compose -f compose.prod.yaml pull && docker compose -f compose.prod.yaml up -d && docker compose -f
                      compose.prod.yaml restart caddy
                    </pre>
                  </li>
                </ol>
              )}
              <DialogFooter showCloseButton>
                {update.dashboard && (
                  <Button render={<a href={`${update.dashboard}/dashboard`} target="_blank" rel="noreferrer" />}>{t("toDashboard")}</Button>
                )}
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </SidebarMenuItem>
      )}
      <SidebarMenuItem>
        <p className="px-2 font-mono text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">v{current}</p>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function useSignOut() {
  const router = useRouter();
  const t = useTranslations("common");
  return async () => {
    const signedOut = await authClient.signOut().then(
      ({ error }) => !error,
      () => false,
    );
    // Still signed in: going to the login would only bounce back. Told, or someone leaves a shared computer signed in.
    if (!signedOut) return window.alert(t("signOutFailed"));
    router.replace(ROUTES.login);
    router.refresh();
  };
}
