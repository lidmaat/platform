// The languages the app knows, and which one a page is shown in (design doc 02 §2.7). There is no
// language in the URL: the choice comes from a cookie, then the browser, then the
// organization's default, always limited to the languages the organization offers.

/** The languages the app is translated in (nl.json, en.json). An organization offers some of them. */
export type Locale = "nl" | "en";
export const LOCALES: readonly Locale[] = ["nl", "en"];

/** Cookie set by the language switcher (same name next-intl uses). */
export const LOCALE_COOKIE = "NEXT_LOCALE";

/** How long the language choice is remembered. */
const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** The `document.cookie` value that remembers a language choice (the attributes in one place). */
export const localeCookie = (locale: Locale, https: boolean): string =>
  `${LOCALE_COOKIE}=${locale}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; samesite=lax${https ? "; secure" : ""}`;

/** Each language in its own language, for language pickers. */
export const LOCALE_NAMES: Record<Locale, string> = { nl: "Nederlands", en: "English" };

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** Languages from an Accept-Language header, best first ("nl-BE,nl;q=0.9,en;q=0.8" → nl, en). */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return [];
  return header
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return { lang: tag.trim().toLowerCase().split("-")[0] ?? "", q: q ? Number(q.slice(2)) : 1, index };
    })
    .filter((l) => l.lang && l.lang !== "*" && l.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)
    .map((l) => l.lang);
}

export function negotiateLocale(input: {
  cookie?: string | null;
  acceptLanguage?: string | null;
  enabled: readonly Locale[];
  fallback: Locale;
}): Locale {
  const offered = (value: unknown): value is Locale => isLocale(value) && input.enabled.includes(value);
  if (offered(input.cookie)) return input.cookie;
  const fromBrowser = parseAcceptLanguage(input.acceptLanguage).find(offered);
  if (fromBrowser) return fromBrowser;
  return offered(input.fallback) ? input.fallback : (input.enabled[0] ?? input.fallback);
}

/** The language of an organization that has not chosen one, and of the first visit before setup. */
export const DEFAULT_LOCALE: Locale = "nl";
/** The time zone of an organization that has not chosen one. */
export const DEFAULT_TIMEZONE = "Europe/Brussels";

/** The organization's languages with the default one first, as forms show them. */
export const orderLocales = ({ locales, defaultLocale }: { locales: readonly Locale[]; defaultLocale: Locale }): Locale[] => [
  defaultLocale,
  ...locales.filter((l) => l !== defaultLocale),
];

/**
 * The languages an organization offers: the default one is always among them, the order
 * follows LOCALES. `wanted` is what was asked for (everything when nothing was).
 */
export function offeredLocales(defaultLocale: Locale, wanted: readonly string[] = LOCALES): Locale[] {
  return LOCALES.filter((l) => l === defaultLocale || wanted.includes(l));
}
