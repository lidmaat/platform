import { env } from "@/env";
import { logger } from "@/server/logger";
import { processState } from "@/server/process-state";

// Tells the administrator that a newer release exists (ADR-012, ADR-014). It never updates anything: images are pinned to a version, so
// a broken release reaches nobody by itself. A self-hosted instance asks GitHub. A hosted one (DASHBOARD_ORIGIN set) asks the dashboard
// that runs it: that offers a release only after it was tried on dev, and many hosted instances share one address (GitHub's rate limit).

const RELEASES_URL = "https://api.github.com/repos/lidmaat/platform/releases/latest";
const CHECK_EVERY_MS = 60 * 60_000;

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const parse = (version: string) => {
  const match = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(version);
  return match ? match.slice(1).map(Number) : null;
};

/** Whether `latest` is a later plain X.Y.Z than `current`; false when either is not one (a development build is "dev"). */
export function isNewer(latest: string, current: string): boolean {
  const [a, b] = [parse(latest), parse(current)];
  if (!a || !b) return false;
  const diff = a.map((n, i) => n - b[i]!).find((d) => d !== 0) ?? 0;
  return diff > 0;
}

/** The version to update to: the latest release on GitHub, or what the dashboard at `dashboardOrigin` offers. Null when it cannot be known. Never throws. */
export async function latestRelease(fetcher: Fetcher = fetch, dashboardOrigin?: string): Promise<string | null> {
  try {
    const res = await fetcher(dashboardOrigin ? `${dashboardOrigin}/api/v1/platform/version` : RELEASES_URL, {
      headers: { accept: dashboardOrigin ? "application/json" : "application/vnd.github+json", "user-agent": "lidmaat-update-check" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { tag_name?: unknown; version?: unknown };
    const version = dashboardOrigin ? body.version : body.tag_name;
    return typeof version === "string" && parse(version) ? version.replace(/^v/, "") : null;
  } catch (error) {
    logger.debug({ err: error }, "update check failed");
    return null;
  }
}

const state = processState("update-check", () => ({ latest: null as string | null, checkedAt: 0, checking: false }));

/**
 * The newer release to tell the administrator about, or null. Answers from memory at once and asks GitHub in the background at
 * most once an hour, so a page never waits on it.
 */
export function newerRelease(now = Date.now()): string | null {
  const { APP_VERSION, UPDATE_CHECK, DASHBOARD_ORIGIN } = env();
  if (!UPDATE_CHECK || !parse(APP_VERSION)) return null;
  if (!state.checking && now - state.checkedAt > CHECK_EVERY_MS) {
    state.checking = true;
    void latestRelease(fetch, DASHBOARD_ORIGIN).then((latest) => {
      state.latest = latest ?? state.latest;
      state.checkedAt = now;
      state.checking = false;
    });
  }
  return state.latest && isNewer(state.latest, APP_VERSION) ? state.latest : null;
}
