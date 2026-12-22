import { inArray } from "drizzle-orm";
import { type Reader } from "@/db";
import { seatingPlanVersion } from "@/db/schema";
import { type Layout, readLayout } from "@/seating/layout";
import { processState } from "@/server/process-state";

// The frozen copies of seating plans (seating_plan_version), read once per process. A version never
// changes (a new plan makes a new one, an unused one is deleted and its id never comes back), and its
// layout is read on every seat page, event page and hold: a few hundred kB of jsonb and a validation
// of every seat each time (measured with scripts/load).

/** Versions kept: a few events on sale at once, each with a plan or two. */
const KEPT = 50;

const cache = processState("events.frozen-layouts", () => new Map<string, Layout>());

/** Shared by every caller: frozen, so a change by mistake throws instead of reaching other requests. */
function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

/** The layouts of these versions, by id (a missing version is left out). */
export async function frozenLayouts(q: Reader, ids: readonly string[]): Promise<Map<string, Layout>> {
  const result = new Map<string, Layout>();
  const missing: string[] = [];
  for (const id of new Set(ids)) {
    const layout = cache.get(id);
    if (!layout) {
      missing.push(id);
      continue;
    }
    // Most recently used last: the first one goes when there are too many.
    cache.delete(id);
    cache.set(id, layout);
    result.set(id, layout);
  }
  if (missing.length > 0) {
    const rows = await q
      .select({ id: seatingPlanVersion.id, layout: seatingPlanVersion.layout })
      .from(seatingPlanVersion)
      .where(inArray(seatingPlanVersion.id, missing));
    for (const row of rows) {
      const layout = freeze(readLayout(row.layout));
      cache.set(row.id, layout);
      result.set(row.id, layout);
    }
    for (const id of cache.keys()) {
      if (cache.size <= KEPT) break;
      cache.delete(id);
    }
  }
  return result;
}

export async function frozenLayout(q: Reader, id: string): Promise<Layout | null> {
  return (await frozenLayouts(q, [id])).get(id) ?? null;
}
