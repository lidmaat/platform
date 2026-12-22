import { type Layout, listSeats, type SeatInfo } from "./layout";
import { type FreeSeat, freeRuns, singleSeatRule } from "./singles";

// "Choose seats for me": a way to pick seats without the plan (WCAG 2.4.5), for a screen reader or a
// small screen. The best choice is `count` free seats side by side in one row, as near as possible to
// the middle of the front of the stage. A choice that leaves no single seat comes first. The server
// still decides: this only proposes the seats to ask for.

/** Where the best seats are: the middle of the stage's front edge, else the middle of the first row. */
function target(layout: Layout, seats: readonly SeatInfo[]): { x: number; y: number } {
  const stage = layout.stage;
  if (stage) return { x: stage.x, y: stage.y + (stage.facing === "down" ? 1 : -1) * stage.depth };
  const xs = seats.map((s) => s.x);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: Math.min(...seats.map((s) => s.y)) };
}

/**
 * The best `count` free seats next to each other (in `zone` when given), or null when there are none.
 * Seats at tables are not chosen: which table suits a party is for the buyer to judge.
 */
export function bestSeats(layout: Layout, count: number, isFree: FreeSeat, zone?: string | null): string[] | null {
  const seats = listSeats(layout).filter((s) => s.groupKind === "row" && (zone === undefined || s.zone === zone));
  if (seats.length === 0 || count < 1) return null;
  const byKey = new Map(seats.map((s) => [s.key, s]));
  const rule = singleSeatRule(layout);
  const to = target(layout, seats);
  const distance = (keys: string[]) => {
    const run = keys.map((k) => byKey.get(k)!);
    const x = run.reduce((sum, s) => sum + s.x, 0) / run.length;
    const y = run.reduce((sum, s) => sum + s.y, 0) / run.length;
    return Math.hypot(x - to.x, y - to.y);
  };
  let best: { keys: string[]; singles: boolean; distance: number } | null = null;
  for (const keys of freeRuns(seats, byKey, count, isFree)) {
    const candidate = { keys, singles: rule.newSingles(keys, isFree).length > 0, distance: distance(keys) };
    if (!best || (best.singles && !candidate.singles) || (best.singles === candidate.singles && candidate.distance < best.distance))
      best = candidate;
  }
  return best?.keys ?? null;
}
