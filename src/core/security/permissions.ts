import type { LocalizedText } from "@/core/text";

// What staff may do (design doc 05 §6). The permissions are fixed in the code, which checks them on the server
// for every API route and admin page, never only in the navigation. The roles are the organization's own (table `role`,
// decided 2026-11-14): a name and a set of these permissions. Four starting roles come with every installation; the
// admin role stays as it is, with every permission, so nobody can lock the organization out.

/** Every permission, in the order the roles page shows them, grouped. */
export const PERMISSION_GROUPS = {
  tickets: [
    /** Create and change seasons, events, performances and prices. */
    "events.manage",
    /** Venues and their seating plans. */
    "venues.manage",
    /** Orders and the live seating overview (read only). */
    "orders.view",
    /** Manual orders at the box office. */
    "orders.create",
    /** Cancel an order, register a refund. */
    "orders.refund",
    /** Exports and revenue per event. */
    "reports.view",
    /** Scan tickets at the door. */
    "tickets.scan",
  ],
  organization: [
    /** Organization settings, payment details, domains. */
    "settings.manage",
    /** Invite staff, change their role, remove accounts. */
    "staff.manage",
    /** Make roles and choose their permissions. */
    "roles.manage",
    /** The audit trail: who changed what (design doc 03 §audit_log). */
    "audit.view",
    /** The IP addresses in it: personal data, only for whoever runs the installation (GDPR). */
    "audit.ips",
    /** The OpenAPI document when API_DOCS=admin (design doc 02 §2.20). */
    "api.docs",
  ],
} as const;

export type Permission = (typeof PERMISSION_GROUPS)[keyof typeof PERMISSION_GROUPS][number];
export const permissions = Object.values(PERMISSION_GROUPS).flat() as [Permission, ...Permission[]];

/** The roles every installation starts with (made by migration 0031_roles); `admin` is the fixed one. */
export const STARTING_ROLES = ["admin", "board", "box_office", "scanner"] as const;
export type StartingRole = (typeof STARTING_ROLES)[number];
export const ADMIN_ROLE = "admin" satisfies StartingRole;

/** What the starting roles may do at first (the organization can change all but the admin). Reads like design doc 05 §6. */
const STARTING_PERMISSIONS: Record<Exclude<StartingRole, "admin">, readonly Permission[]> = {
  board: ["orders.view", "reports.view", "audit.view"],
  box_office: ["orders.view", "orders.create", "tickets.scan"],
  scanner: ["tickets.scan"],
};

export function startingPermissions(role: StartingRole): Permission[] {
  return role === "admin" ? [...permissions] : [...STARTING_PERMISSIONS[role]];
}

/** A role as the code sees it: who has it may do what is in `permissions`. */
export type StaffRole = {
  id: string;
  /** Which starting role it is, or null for one the organization made. */
  key: string | null;
  name: LocalizedText;
  permissions: readonly Permission[];
};

/** The admin role: every permission, now and later, whatever is stored. */
export const isAdminRole = (role: Pick<StaffRole, "key">) => role.key === ADMIN_ROLE;

/** The permissions of a stored role: every one for the admin; for the others, only those the code still knows, in order. */
export function rolePermissions(key: string | null, stored: readonly string[]): Permission[] {
  if (key === ADMIN_ROLE) return [...permissions];
  return permissions.filter((p) => stored.includes(p));
}

export function can(role: Pick<StaffRole, "permissions">, permission: Permission): boolean {
  return role.permissions.includes(permission);
}

/** Permissions that hand out access or change the organization. */
export const POWERFUL: readonly Permission[] = ["settings.manage", "staff.manage", "roles.manage"];

/**
 * Whether a role can hand out access or change the organization: one leaked password or link for it is enough to take
 * over. Only a fact about the role; each policy below decides on its own what it does with it.
 */
export function isPowerful(role: Pick<StaffRole, "permissions">): boolean {
  return POWERFUL.some((p) => can(role, p));
}

/** Strongly advised (not forced) to use two-factor authentication: the banner in the admin, and an alert when it goes off. */
export const recommendsTwoFactor = (role: Pick<StaffRole, "permissions">): boolean => isPowerful(role);

/** Gets the mails about sensitive changes (src/modules/staff/alerts.ts). */
export const receivesSecurityAlerts = (role: Pick<StaffRole, "permissions">): boolean => isPowerful(role);

/**
 * How long a link to join the staff works (src/modules/staff/invites.ts): shorter for a powerful role, the role a stolen
 * link would give the most.
 */
export const inviteDays = (role: Pick<StaffRole, "permissions">): number => (isPowerful(role) ? 2 : 7);

/** Whether someone with `actor` may give `role` to someone (or change it): only permissions they have themselves. */
export function canGrant(actor: Pick<StaffRole, "permissions">, role: Pick<StaffRole, "permissions">): boolean {
  return role.permissions.every((p) => can(actor, p));
}

// How long a staff login lasts (src/modules/auth/index.ts).

/**
 * Better Auth's cookies are named `<prefix>.session_token` (with `__Secure-` in front on https).
 * Set explicitly, so an upgrade cannot rename the cookie the API documents.
 */
export const COOKIE_PREFIX = "better-auth";
export const SESSION_COOKIE = `${COOKIE_PREFIX}.session_token`;

/** Without use, a session ends after this long. */
export const SESSION_IDLE_SECONDS = 60 * 60 * 24 * 14;

/** However much it is used, a session ends this long after signing in. */
export const SESSION_MAX_SECONDS = 60 * 60 * 24 * 30;

/** "Trust this device" after a 2FA code: no second step on that browser for this many days. */
export const TRUST_DEVICE_DAYS = 7;

export function isSessionTooOld(createdAt: Date, now = new Date()): boolean {
  return now.getTime() - createdAt.getTime() > SESSION_MAX_SECONDS * 1000;
}

/** How long a password reset link works. */
export const RESET_LINK_MINUTES = 60;

// One-time code that protects /setup on a fresh instance (design doc 02 §2.16).

// No 0/O, 1/I/L: the code is read from a terminal and typed over by hand.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const GROUPS = 4;
const GROUP_LENGTH = 4;
const SETUP_CODE_LENGTH = GROUPS * GROUP_LENGTH;
/** Bytes at or above this would make the first symbols more likely (256 is no multiple of 31). */
const UNBIASED_BELOW = 256 - (256 % ALPHABET.length);

/**
 * Formats random bytes as e.g. "7KQ2-M9XA-4HTR-B3ZP" (16 symbols, ~79 bits). Bytes that
 * would bias the symbols are skipped, so pass more than 16: 32 are enough
 * but for a chance of about 1 in 10^9.
 */
export function formatSetupCode(random: Uint8Array): string {
  const symbols = [...random].filter((b) => b < UNBIASED_BELOW).map((b) => ALPHABET[b % ALPHABET.length]);
  if (symbols.length < SETUP_CODE_LENGTH) throw new Error("not enough usable random bytes");
  const groups = Array.from({ length: GROUPS }, (_, g) => symbols.slice(g * GROUP_LENGTH, (g + 1) * GROUP_LENGTH).join(""));
  return groups.join("-");
}

/** Makes typed input comparable: ignores case, spaces and dashes. */
export function normalizeSetupCode(input: string): string {
  return input.toUpperCase().replace(/[^0-9A-Z]/g, "");
}
