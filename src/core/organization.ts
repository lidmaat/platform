// Rules for the organization's own details (design doc 03 §organization). Pure functions: used by
// the settings API and the settings form.

export const LEGAL_FORMS = ["vzw", "ivzw", "stichting", "feitelijke_vereniging", "other"] as const;
export type LegalForm = (typeof LEGAL_FORMS)[number];

/**
 * A Belgian enterprise number (KBO/BCE) as 0123.456.789, or null when it is not valid.
 * Accepts spaces, dots and a "BE" prefix. The last two digits are 97 - (first eight mod 97).
 */
export function normalizeEnterpriseNumber(input: string): string | null {
  const digits = input.replace(/^\s*BE/i, "").replace(/[\s.]/g, "");
  const ten = /^\d{9}$/.test(digits) ? `0${digits}` : digits;
  if (!/^[01]\d{9}$/.test(ten)) return null;
  if (97 - (Number(ten.slice(0, 8)) % 97) !== Number(ten.slice(8))) return null;
  return `${ten.slice(0, 4)}.${ten.slice(4, 7)}.${ten.slice(7)}`;
}

/** The Belgian VAT number that belongs to an enterprise number: BE0123456789. */
export function vatNumberFor(enterpriseNumber: string): string {
  return `BE${enterpriseNumber.replace(/\./g, "")}`;
}

/**
 * A link the public pages may show for the organization: https, a plain ASCII domain name
 * (no IP address, localhost or lookalike letters) and no login in front of it.
 */
export function isPublicWebsiteUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const host = url.hostname;
  const isName = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host) && !host.split(".").some((label) => label.startsWith("xn--"));
  return url.protocol === "https:" && !url.username && !url.password && isName && host !== "localhost" && !host.endsWith(".localhost");
}

export type OrganizationAddress = { street: string; postalCode: string; city: string; country: string };

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Lidmaat's own petrol (same as --brand in globals.css), used while the organization has no color. */
export const DEFAULT_BRAND_COLOR = "#0e5a66";

/** WCAG contrast ratio between two #rrggbb colors (1–21). */
export function contrastRatio(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r = 0, g = 0, bl = 0] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** White text on buttons in the brand color must stay readable (WCAG AA: 4.5). */
export const readableWithWhite = (color: string) => contrastRatio(color, "#ffffff") >= 4.5;

/** #rrggbb → [hue 0–360, saturation 0–1, lightness 0–1]. */
function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

/** [hue 0–360, saturation 0–1, lightness 0–1] → #rrggbb. */
function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `#${[r, g, b]
    .map((v) =>
      Math.round((v + m) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/**
 * The opposite of a #rrggbb color: hue rotated 180°, lightness pushed to the side that contrasts
 * most, so the two always differ in hue and brightness (at least 3:1, WCAG 1.4.11 — the same bar
 * as faintOnPlan). Used to highlight a seat in its own opposite, whatever its zone color is. A
 * non-hex input (a CSS variable) is returned unchanged.
 */
export function oppositeColor(color: string): string {
  if (!HEX_COLOR.test(color)) return color;
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const [h, s] = rgbToHsl(r, g, b);
  // Both lightness extremes of the opposite hue; the one that contrasts most wins (a mid grey
  // needs the dark one, a saturated mid tone like red needs the light one).
  const candidates = [hslToHex((h + 180) % 360, s, 0.16), hslToHex((h + 180) % 360, s, 0.88)].sort(
    (a, b) => contrastRatio(color, b) - contrastRatio(color, a),
  );
  const [best] = candidates;
  if (contrastRatio(color, best!) >= 3) return best!;
  return contrastRatio(color, "#000000") >= contrastRatio(color, "#ffffff") ? "#000000" : "#ffffff";
}

/** The page background (--ground in globals.css): the brand color is also used as text on it. */
const GROUND = "#faf8f3";

/** `color` moved `amount` (0–1) of the way towards `target`, as #rrggbb. */
function mix(color: string, target: string, amount: number): string {
  const channel = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5]
    .map((i) => Math.round(channel(color, i) + (channel(target, i) - channel(color, i)) * amount))
    .map((c) => c.toString(16).padStart(2, "0"))
    .join("")}`;
}

/**
 * The colors public pages make from the organization's brand color (the --brand, --brand-dark and
 * --brand-tint tokens). A color too light for white text (or for text on the page) is darkened until it
 * is readable (WCAG AA, 4.5), so a buyer can always read the buttons; dark is for hover and headings,
 * tint for soft backgrounds with dark text on them.
 */
export function brandPalette(color: string): { brand: string; dark: string; tint: string } {
  const base = color.toLowerCase();
  let brand = base;
  for (let step = 1; contrastRatio(brand, GROUND) < 4.5 && step <= 20; step++) brand = mix(base, "#000000", step * 0.05);
  return { brand, dark: mix(brand, "#000000", 0.3), tint: mix(brand, "#ffffff", 0.86) };
}

/** Time zones this runtime knows (IANA names, e.g. Europe/Brussels). */
// Belgium and its neighbours first; every other IANA zone after them.
const COMMON_ZONES = ["Europe/Brussels", "Europe/Amsterdam", "Europe/Luxembourg", "Europe/Paris", "Europe/Berlin"];

/**
 * Time zones to choose from, as this runtime names them, plus `current` if the runtime
 * no longer lists it. Build it on the server only: browsers ship other ICU versions
 * (e.g. Africa/Asmara vs. Africa/Asmera), which breaks hydration.
 */
export function timeZoneOptions(current?: string): string[] {
  const all = Intl.supportedValuesOf("timeZone");
  const zones = [...COMMON_ZONES, ...all.filter((z) => !COMMON_ZONES.includes(z))];
  return current && !zones.includes(current) ? [current, ...zones] : zones;
}

/**
 * The zone as the runtime spells it ("europe/brussels" → "Europe/Brussels", "utc" → "UTC"),
 * or null. Only named zones: a fixed offset such as "+01:00" knows no summer time, so every
 * time would be an hour off half the year.
 */
export function canonicalTimeZone(value: string): string | null {
  let zone: string;
  try {
    zone = new Intl.DateTimeFormat("en", { timeZone: value.trim() }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
  return zone === "UTC" || zone.includes("/") ? zone : null;
}
