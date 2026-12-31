// The audit trail (design doc 03 §audit_log): who changed what, when. Rows are only ever added;
// the database refuses changes except clearing the IP after IP_RETENTION_DAYS and
// unlinking a deleted account (the name stays as a snapshot).

export const AUDIT_ACTIONS = [
  "organization.setup",
  "settings.update",
  "staff.role_change",
  "staff.access_remove",
  "staff.owner_transfer",
  "staff.invite_create",
  "staff.invite_resend",
  "staff.invite_revoke",
  "staff.invite_accept",
  "role.create",
  "role.update",
  "role.delete",
  "account.profile_update",
  "account.password_change",
  "account.password_reset",
  "account.2fa_enable",
  "account.2fa_disable",
  "account.2fa_backup_codes",
  "account.sso_sign_in",
  "venue.create",
  "venue.update",
  "venue.archive",
  "venue.restore",
  "venue.delete",
  "venue.seating_plan_create",
  "venue.seating_plan_rename",
  "venue.seating_plan_delete",
  "venue.seating_plan_freeze",
  "season.create",
  "season.update",
  "season.delete",
  "event.create",
  "event.update",
  "event.delete",
  "event.duplicate",
  "event.performance_create",
  "event.performance_update",
  "event.performance_seating_renew",
  "event.seats_block",
  "event.seats_unblock",
  "event.performance_delete",
  "event.ticket_type_create",
  "event.ticket_type_update",
  "event.ticket_type_delete",
  "event.ticket_type_reorder",
  "event.ticket_limits_update",
  "event.time_slots_create",
  "waiting_list.remove",
  "event.extra_create",
  "event.extra_update",
  "event.extra_delete",
  "event.status_change",
  "event.name_card_update",
  "subscription.create",
  "subscription.update",
  "subscription.delete",
  "subscription.renewal_start",
  "subscription.renewal_remind",
  "discount.create",
  "discount.update",
  "discount.delete",
  "payment_provider.update",
  "order.cancel",
  "order.note_update",
  "order.ticket_rename",
  "order.attention_resolve",
  "order.mail_resend",
  "order.refund",
  "order.refund_settle",
  "order.tickets_cancel",
  "order.create",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Groups for filtering the list: the part before the dot. */
export const AUDIT_GROUPS = [...new Set(AUDIT_ACTIONS.map((a) => a.split(".")[0]))] as (
  | "organization"
  | "settings"
  | "staff"
  | "role"
  | "account"
  | "venue"
  | "season"
  | "event"
  | "subscription"
  | "discount"
  | "payment_provider"
  | "order"
  | "waiting_list"
)[];
export type AuditGroup = (typeof AUDIT_GROUPS)[number];

export const ACTOR_TYPES = ["user", "system", "api"] as const;
type ActorType = (typeof ACTOR_TYPES)[number];

/** Who did it. `name` is kept as it was, so the row still reads well after the account is gone. */
export type Actor = { type: ActorType; userId: string | null; name: string | null; ip: string | null };

/** Per field: the value before and after. Missing `from` = newly set, missing `to` = removed. */
export type AuditChanges = Record<string, { from?: unknown; to?: unknown }>;

/** IP addresses are personal data: cleared from audit rows after this many days. */
export const IP_RETENTION_DAYS = 90;

export const REDACTED = "[redacted]";

// Never in the audit trail, whatever the feature passes in.
const SECRET_KEY = /password|secret|token|backup|otp|totp|code|api.?key/i;

function redact(key: string, value: unknown): unknown {
  if (value === undefined || value === null) return value;
  return SECRET_KEY.test(key) ? REDACTED : value;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The fields of `after` whose value differs from `before`. Secret-looking fields only show
 * that they changed. Empty when nothing changed.
 */
export function diffChanges(before: Record<string, unknown>, after: Record<string, unknown>): AuditChanges {
  const changes: AuditChanges = {};
  for (const [key, to] of Object.entries(after)) {
    if (to === undefined) continue;
    const from = before[key];
    if (same(from, to)) continue;
    changes[key] = {
      ...(from === undefined || from === null ? {} : { from: redact(key, from) }),
      ...(to === null ? {} : { to: redact(key, to) }),
    };
  }
  return changes;
}

/** Values to record as they are, e.g. for something new. Secrets are redacted the same way. */
export function snapshot(values: Record<string, unknown>): AuditChanges {
  return diffChanges({}, values);
}
