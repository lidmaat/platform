import type { Locale } from "./locale";

// What no name or title should hold: control characters (NUL even makes Postgres refuse the
// text), bidi overrides and isolates (they reorder what a reader sees, in mails too), zero-width
// space and byte order mark. Joiners stay: emoji and some scripts need them.
const NOT_ALLOWED = /[\u0000-\u0008\u000b-\u001f\u007f​‪-‮⁦-⁩﻿]/;
const LINE_BREAKS = /[\n\r\t]/;

/** Text without the characters above; one line unless `multiline`. */
export const isSafeText = (text: string, options: { multiline?: boolean } = {}): boolean =>
  !NOT_ALLOWED.test(text) && (!!options.multiline || !LINE_BREAKS.test(text));

/**
 * An e-mail address as the database holds it: trimmed and lower case. Better Auth stores
 * logins like this, so a lookup by this value hits the unique index on `user.email`.
 */
export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

/** A LIKE/ILIKE pattern for "contains `text`": `%`, `_` and `\` typed by someone are letters, not wildcards. */
export const containsPattern = (text: string): string => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

// Readable, stable URL parts (design doc 02 §2.20): `/e/peter-pan`, never an id.

export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_SLUG_LENGTH = 60;

/** "Seizoen 2027–2028: Één!" → "seizoen-2027-2028-een". Empty when nothing usable is left. */
export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, "");
}

/** `base`, or `base-2`, `base-3`, ... : the first one `taken` does not contain. */
export function uniqueSlug(base: string, taken: ReadonlySet<string>, fallback = "item"): string {
  const root = base || fallback;
  if (!taken.has(root)) return root;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${root.slice(0, MAX_SLUG_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

// Text that an organization enters per language, e.g. an event title.
// Stored as jsonb: { "nl": "Peter Pan", "en": "Peter Pan" }.
export type LocalizedText = Partial<Record<Locale, string>>;

/**
 * Picks the best available translation: requested locale → organization default →
 * first non-empty value. Returns "" when nothing is filled in.
 */
export function resolveText(text: LocalizedText | null | undefined, locale: Locale, fallback: Locale): string {
  if (!text) return "";
  const pick = (l: Locale) => text[l]?.trim() || undefined;
  return pick(locale) ?? pick(fallback) ?? Object.values(text).find((v) => v?.trim()) ?? "";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether an id from outside (a URL, a cookie) is one Postgres accepts: anything else fails in the query itself. */
export const isUuid = (value: string): boolean => UUID.test(value);
