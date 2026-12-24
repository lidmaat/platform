import { rowDefaults } from "./edit";
import { itemBounds, itemKeys, STAGE_KEY, findGroup } from "./items";
import { type Box, type Layout } from "./layout";

// Snapping guides: while something is dragged or placed, it clicks onto the
// lines that matter in a hall: its walls, centre and quarters, the middle of the stage, the edges
// and middles of what is already there, and one row pitch in front of or behind a row. And
// the distances that come with it: how far the dragged thing is from its neighbours.

type GuideKind = "plan" | "stage" | "item" | "pitch";
/** A line at `at` along one axis: "x" is a vertical line (x = at), "y" a horizontal one. */
export type Guide = { axis: "x" | "y"; at: number; kind: GuideKind };
export type Anchors = { x: number[]; y: number[] };

/** How close (in screen pixels) something has to come to a line to click onto it. */
export const SNAP_PIXELS = 8;

const sides = (b: Box): Anchors => ({ x: [b.x, b.x + b.width / 2, b.x + b.width], y: [b.y, b.y + b.height / 2, b.y + b.height] });

/** The lines things snap to (the walls too), leaving out the items in `exclude` (what is being moved). */
const allLines = new WeakMap<Layout, Guide[]>();

/** The lines for the whole plan are kept per layout: placing asks for them on every pointer move. */
export function snapLines(layout: Layout, exclude: ReadonlySet<string> = new Set()): Guide[] {
  if (exclude.size > 0) return computeSnapLines(layout, exclude);
  let lines = allLines.get(layout);
  if (!lines) allLines.set(layout, (lines = computeSnapLines(layout, exclude)));
  return lines;
}

function computeSnapLines(layout: Layout, exclude: ReadonlySet<string>): Guide[] {
  const lines: Guide[] = [
    ...[0, 0.25, 0.5, 0.75, 1].map((f): Guide => ({ axis: "x", at: Math.round(layout.width * f), kind: "plan" })),
    ...[0, 0.5, 1].map((f): Guide => ({ axis: "y", at: Math.round(layout.height * f), kind: "plan" })),
  ];
  if (layout.stage && !exclude.has(STAGE_KEY)) lines.push({ axis: "x", at: layout.stage.x, kind: "stage" });
  const pitch = rowDefaults(layout).rowPitch;
  for (const key of itemKeys(layout)) {
    if (exclude.has(key)) continue;
    const box = itemBounds(layout, key);
    if (box) {
      const { x, y } = sides(box);
      lines.push(...x.map((at): Guide => ({ axis: "x", at, kind: "item" })), ...y.map((at): Guide => ({ axis: "y", at, kind: "item" })));
    }
    const group = findGroup(layout, key);
    if (group?.kind === "row" && group.geometry) {
      const { x, y } = group.geometry;
      lines.push(
        { axis: "x", at: x, kind: "item" },
        { axis: "y", at: y, kind: "item" },
        { axis: "y", at: y - pitch, kind: "pitch" },
        { axis: "y", at: y + pitch, kind: "pitch" },
      );
    }
  }
  return lines;
}

/** The box around the items in `keys`. */
export function boundsOf(layout: Layout, keys: ReadonlySet<string>): Box | null {
  const boxes = [...keys].map((k) => itemBounds(layout, k)).filter((b): b is Box => b !== null);
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) - x, height: Math.max(...boxes.map((b) => b.y + b.height)) - y };
}

/** The points of the items in `keys` that snap: the edges and middle of their box, and a row's own line. */
export function anchorsOf(layout: Layout, keys: ReadonlySet<string>): Anchors {
  const box = boundsOf(layout, keys);
  if (!box) return { x: [], y: [] };
  const anchors = sides(box);
  if (keys.size === 1) {
    const group = findGroup(layout, [...keys][0]!);
    if (group?.kind === "row" && group.geometry) {
      anchors.x.push(group.geometry.x);
      anchors.y.push(group.geometry.y);
    }
  }
  return anchors;
}

/**
 * The shift (dx, dy) adjusted so one of the anchors lands on a line, per axis, when one is
 * within `threshold`; else `fallback` decides (the grid). Returns the lines it landed on.
 */
export function snapShift(
  anchors: Anchors,
  lines: readonly Guide[],
  dx: number,
  dy: number,
  threshold: number,
  fallback: (v: number) => number = (v) => v,
): { dx: number; dy: number; guides: Guide[] } {
  const axis = (name: "x" | "y", shift: number) => {
    // The nearest line wins; the hall's and the stage's lines count as twice as near as an item's edge.
    let best: { delta: number; score: number } | null = null;
    for (const line of lines) {
      if (line.axis !== name) continue;
      for (const a of anchors[name]) {
        const delta = line.at - (a + shift);
        const score = Math.abs(delta) * (line.kind === "item" ? 1 : 0.5);
        if (Math.abs(delta) <= threshold && (!best || score < best.score)) best = { delta, score };
      }
    }
    if (!best) return { shift: fallback(shift), guides: [] };
    const snapped = shift + best.delta;
    // Every line an anchor now lies on (more can line up at once); the strongest kind once.
    const hits = lines.filter((line) => line.axis === name && anchors[name].some((a) => Math.abs(line.at - (a + snapped)) < 0.5));
    const seen = new Set<number>();
    const order: GuideKind[] = ["pitch", "stage", "plan", "item"];
    const guides = hits
      .sort((p, q) => order.indexOf(p.kind) - order.indexOf(q.kind))
      .filter((g) => !seen.has(g.at) && seen.add(g.at))
      .sort((p, q) => p.at - q.at);
    return { shift: Math.round(snapped * 10) / 10, guides };
  };
  const x = axis("x", dx);
  const y = axis("y", dy);
  return { dx: x.shift, dy: y.shift, guides: [...x.guides, ...y.guides] };
}

/** A point snapped to the lines (placing a row or table), or to `fallback` (the grid). */
export function snapPoint(layout: Layout, point: { x: number; y: number }, threshold: number, fallback?: (v: number) => number) {
  const { dx, dy, guides } = snapShift({ x: [point.x], y: [point.y] }, snapLines(layout), 0, 0, threshold);
  const x = guides.some((g) => g.axis === "x") ? point.x + dx : (fallback ?? ((v: number) => v))(point.x);
  const y = guides.some((g) => g.axis === "y") ? point.y + dy : (fallback ?? ((v: number) => v))(point.y);
  return { point: { x, y }, guides };
}

export type Gap = { from: { x: number; y: number }; to: { x: number; y: number }; length: number };

/**
 * The free distance from `box` to the nearest thing on its left, right, top and bottom: an
 * item it lines up with on the other axis, else the wall. Items it overlaps are skipped.
 */
export function gapsAround(layout: Layout, box: Box, exclude: ReadonlySet<string>): Gap[] {
  const others = itemKeys(layout)
    .filter((k) => !exclude.has(k))
    .map((k) => itemBounds(layout, k))
    .filter((b): b is Box => b !== null);
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const across = (b: Box, axis: "x" | "y") =>
    axis === "x" ? b.y < bottom && b.y + b.height > box.y : b.x < right && b.x + b.width > box.x;
  // Nearest edge per direction: the wall, unless something lies in between.
  let left = 0;
  let toRight = layout.width;
  let top = 0;
  let toBottom = layout.height;
  for (const b of others) {
    if (across(b, "x")) {
      if (b.x + b.width <= box.x) left = Math.max(left, b.x + b.width);
      if (b.x >= right) toRight = Math.min(toRight, b.x);
    }
    if (across(b, "y")) {
      if (b.y + b.height <= box.y) top = Math.max(top, b.y + b.height);
      if (b.y >= bottom) toBottom = Math.min(toBottom, b.y);
    }
  }
  const gap = (from: { x: number; y: number }, to: { x: number; y: number }): Gap => ({
    from,
    to,
    length: Math.round(Math.hypot(to.x - from.x, to.y - from.y)),
  });
  return [
    gap({ x: left, y: cy }, { x: box.x, y: cy }),
    gap({ x: right, y: cy }, { x: toRight, y: cy }),
    gap({ x: cx, y: top }, { x: cx, y: box.y }),
    gap({ x: cx, y: bottom }, { x: cx, y: toBottom }),
  ].filter((g) => g.length > 0);
}

// Undo and redo for the editor. Every edit is a pure function from one layout to
// the next, so the history is a list of layouts. Changes with the same `group` (one drag, one
// slider movement, typing in one field) count as one step.

export const HISTORY_LIMIT = 100;

export type History<T> = {
  past: T[];
  present: T;
  future: T[];
  /** The group of the last change; the next change in the same group replaces it. */
  group: string | null;
};

export function startHistory<T>(present: T): History<T> {
  return { past: [], present, future: [], group: null };
}

export function record<T>(history: History<T>, next: T, group: string | null = null): History<T> {
  if (next === history.present) return history;
  if (group !== null && group === history.group) return { ...history, present: next, future: [] };
  return { past: [...history.past, history.present].slice(-HISTORY_LIMIT), present: next, future: [], group };
}

export function undo<T>(history: History<T>): History<T> {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future], group: null };
}

export function redo<T>(history: History<T>): History<T> {
  const [next, ...future] = history.future;
  if (next === undefined) return history;
  return { past: [...history.past, history.present], present: next, future, group: null };
}

/** Ends the current group: the next change is a step of its own. */
export function closeGroup<T>(history: History<T>): History<T> {
  return history.group === null ? history : { ...history, group: null };
}
