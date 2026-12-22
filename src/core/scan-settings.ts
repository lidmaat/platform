// The scan page's choice of event and date (design doc 12): which performance is scanned for. Kept in a
// cookie, like the language and the sidebar state — the choice is per device, not per organization,
// so no table is needed. The settings page (/dashboard/settings/scan) writes it, /dashboard/tickets/scan reads it
// server-side, so the scan page can show the chosen event before the client code runs.

/** Cookie set by the scan settings page. */
export const SCAN_SETTINGS_COOKIE = "lidmaat_scan_settings";

/** How long the choice is remembered. */
const SCAN_SETTINGS_MAX_AGE = 60 * 60 * 24 * 365;

/** What the scan settings page saves: the performance (event + date) to scan for. */
export type ScanSettings = { performanceId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parse the cookie value into settings; anything that is not exactly one performance id is no
 * settings (then the scan page falls back to its own default). Pure: same input → same output.
 */
export function parseScanSettings(raw: string | null | undefined): ScanSettings | null {
  if (!raw) return null;
  // Written encoded (JSON contains quotes, which are not cookie-octets); read both, raw first.
  const candidates = [raw];
  try {
    candidates.push(decodeURIComponent(raw));
  } catch {
    // A stray "%" — only the raw value is left to try.
  }
  for (const candidate of candidates) {
    try {
      const value: unknown = JSON.parse(candidate);
      if (typeof value !== "object" || value === null) continue;
      const { performanceId } = value as Record<string, unknown>;
      if (typeof performanceId === "string" && UUID.test(performanceId)) return { performanceId };
    } catch {
      // Not JSON — try the next candidate.
    }
  }
  return null;
}

/** The `document.cookie` value that remembers the scan settings (the attributes in one place). */
export function scanSettingsCookie(settings: ScanSettings, https: boolean): string {
  return `${SCAN_SETTINGS_COOKIE}=${encodeURIComponent(JSON.stringify(settings))}; path=/; max-age=${SCAN_SETTINGS_MAX_AGE}; samesite=lax${https ? "; secure" : ""}`;
}
