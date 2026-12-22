import { type Layout, listSeats, type SeatInfo } from "./layout";

// "No single seats" (design doc 05 §4): a free seat with no free seat next to it, between taken seats
// or the end of a row or an aisle, is hard to sell. Neighbours come from the plan itself, so the
// server (which decides) and the seat map (which marks better choices) use the same rule.
// Tables have no neighbours: the rule does not apply there.

export type FreeSeat = (key: string) => boolean;

export type SingleSeatRule = {
  /** The seats next to `taking` (in their row): the ones whose state the rule reads besides the choice itself. */
  near(taking: readonly string[]): string[];
  /** The seats a choice would leave alone that were not alone before. Empty = fine. */
  newSingles(taking: readonly string[], isFree: FreeSeat): string[];
  /**
   * Whether there is a way to take `count` seats next to each other without leaving a single
   * seat, among seats of `zones` (all zones when null). The exception to the rule: when there is
   * none, a choice that leaves a single seat is allowed.
   */
  hasBetterChoice(count: number, zones: ReadonlySet<string | null> | null, isFree: FreeSeat, not?: ReadonlySet<string>): boolean;
  /**
   * Seats to point out for a party of `count`: the (up to `limit`) nearest runs of free seats side by
   * side that leave no single seat, nearest to the seat `from`.
   */
  suggest(count: number, isFree: FreeSeat, from: string, limit?: number): string[];
  /** The free seats that can be taken one at a time without leaving a single seat, for marking. */
  goodSeats(isFree: FreeSeat, zones?: ReadonlySet<string | null> | null): Set<string>;
};

/**
 * Runs of `count` free seats side by side (row seats only), from the left end of every row.
 * `byKey` holds the same seats by key; a seat missing from it (another zone) ends a run.
 */
export function* freeRuns(
  seats: readonly SeatInfo[],
  byKey: ReadonlyMap<string, SeatInfo>,
  count: number,
  isFree: FreeSeat,
): Generator<string[]> {
  for (const start of seats) {
    if (start.leftKey !== null && byKey.has(start.leftKey)) continue;
    const run: SeatInfo[] = [];
    for (let s: SeatInfo | undefined = start; s; s = s.rightKey ? byKey.get(s.rightKey) : undefined) run.push(s);
    for (let i = 0; i + count <= run.length; i++) {
      const window = run.slice(i, i + count);
      if (window.every((s) => isFree(s.key))) yield window.map((s) => s.key);
    }
  }
}

// One rule per layout: a layout does not change (an edit makes a new one), and a hold asks for it on every
// request (the server keeps frozen layouts, src/modules/events/frozen-layout.ts).
const rules = new WeakMap<Layout, SingleSeatRule>();

export function singleSeatRule(layout: Layout): SingleSeatRule {
  let rule = rules.get(layout);
  if (!rule) rules.set(layout, (rule = buildRule(layout)));
  return rule;
}

function buildRule(layout: Layout): SingleSeatRule {
  const seats = listSeats(layout).filter((s) => s.groupKind === "row");
  const byKey = new Map<string, SeatInfo>(seats.map((s) => [s.key, s]));

  // Free, and with nothing free on either side.
  const alone = (s: SeatInfo, isFree: FreeSeat, taking: ReadonlySet<string>) => {
    const free = (key: string | null) => key !== null && isFree(key) && !taking.has(key);
    return free(s.key) && !free(s.leftKey) && !free(s.rightKey);
  };

  // Taking seats only changes the seats next to them: the singles to check are these.
  const around = (taking: readonly string[]) => {
    const near = new Set<string>();
    for (const key of taking) {
      const s = byKey.get(key);
      if (!s) continue;
      for (const n of [s.leftKey, s.rightKey]) if (n && !taking.includes(n)) near.add(n);
    }
    return [...near];
  };

  const newSingles: SingleSeatRule["newSingles"] = (taking, isFree) => {
    const set = new Set(taking);
    return around(taking).filter((key) => {
      const s = byKey.get(key)!;
      return alone(s, isFree, set) && !alone(s, isFree, new Set());
    });
  };

  const windows = (count: number, isFree: FreeSeat) => freeRuns(seats, byKey, count, isFree);

  const inZones = (keys: string[], zones: ReadonlySet<string | null> | null) =>
    !zones || keys.every((k) => zones.has(byKey.get(k)?.zone ?? null));

  return {
    near: around,
    newSingles,
    hasBetterChoice(count, zones, isFree, not = new Set()) {
      const free: FreeSeat = (key) => isFree(key) && !not.has(key);
      for (const window of windows(count, free)) {
        if (inZones(window, zones) && newSingles(window, free).length === 0) return true;
      }
      return false;
    },
    suggest(count, isFree, from, limit = 3) {
      const origin = byKey.get(from);
      const found = [...windows(count, isFree)].filter((w) => newSingles(w, isFree).length === 0);
      const distance = (w: string[]) => {
        const s = byKey.get(w[0]!)!;
        return origin ? Math.hypot(s.x - origin.x, s.y - origin.y) : 0;
      };
      return [
        ...new Set(
          found
            .sort((a, b) => distance(a) - distance(b))
            .slice(0, limit)
            .flat(),
        ),
      ];
    },
    goodSeats(isFree, zones = null) {
      const good = new Set<string>();
      for (const s of seats) {
        if (!isFree(s.key) || !inZones([s.key], zones)) continue;
        if (newSingles([s.key], isFree).length === 0) good.add(s.key);
      }
      return good;
    },
  };
}
