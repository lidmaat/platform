import { ROUTES } from "@/core/constants";
import { can, type Permission, type StaffRole } from "@/core/security/permissions";

// The tabs of Settings and who sees each (design doc 05 §6). The menu links to the first one a role may open.

export const SETTINGS_TABS = [
  { href: ROUTES.settings, label: "organization", permission: "settings.manage" },
  { href: ROUTES.settingsPayments, label: "payments", permission: "settings.manage" },
  { href: ROUTES.accounts, label: "accounts", permission: "staff.manage" },
  { href: ROUTES.roles, label: "roles", permission: "roles.manage" },
  { href: ROUTES.seasons, label: "seasons", permission: "events.manage" },
  { href: ROUTES.audit, label: "audit", permission: "audit.view" },
] as const satisfies readonly { href: string; label: string; permission: Permission }[];

export const settingsTabsFor = (role: Pick<StaffRole, "permissions">) => SETTINGS_TABS.filter((tab) => can(role, tab.permission));
