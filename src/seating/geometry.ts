import { type Layout, type Numbering, type Row, type RowGeometry, type Seat, type Stage } from "./layout";

// Placing seats (design doc 02 §2.8): the maths the editor uses to put down a row of N seats, also
// curved, with the usual Belgian numbering schemes. Positions are seat centers.

/**
 * Labels for `count` seats, listed left to right as drawn on the plan:
 * - left-to-right: 1 2 3 …; right-to-left: … 3 2 1;
 * - odd-left: 7 5 3 1 2 4 6 (odd numbers on the left half, 1 and 2 in the middle);
 * - odd-right: the mirror image, 6 4 2 1 3 5 7.
 */
export function seatNumbers(count: number, numbering: Numbering, first = 1): string[] {
  const n = Math.max(0, Math.floor(count));
  const linear = Array.from({ length: n }, (_, i) => first + i);
  if (numbering === "left-to-right") return linear.map(String);
  if (numbering === "right-to-left") return linear.reverse().map(String);
  const odd = Math.ceil(n / 2);
  const even = n - odd;
  const odds = Array.from({ length: odd }, (_, i) => 2 * i + 1);
  const evens = Array.from({ length: even }, (_, i) => 2 * i + 2);
  const order = numbering === "odd-left" ? [...odds.reverse(), ...evens] : [...evens.reverse(), ...odds];
  return order.map((v) => String(v + first - 1));
}

/**
 * Centers of `count` seats from `start` (the leftmost seat) to the right, `spacing` apart.
 * `curve` bends the row: the middle seat sits `curve` units lower (positive) or higher
 * (negative) than the ends, along a smooth arc.
 */
export function rowPositions(count: number, start: { x: number; y: number }, spacing: number, curve = 0): { x: number; y: number }[] {
  const n = Math.max(0, Math.floor(count));
  return Array.from({ length: n }, (_, i) => {
    // -1 at the ends, 0 in the middle.
    const t = n === 1 ? 0 : (2 * i) / (n - 1) - 1;
    return { x: round(start.x + i * spacing), y: round(start.y + curve * (1 - t * t)) };
  });
}

const round = (v: number) => Math.round(v * 100) / 100;

// The stage (design doc 02 §2.8): its outline, what lies on it, and the curve rows follow
// around it. All in centimetres.

/** +1 when the audience sits below the stage (larger y), -1 when above. */
export const towardsAudience = (stage: Stage) => (stage.facing === "down" ? 1 : -1);

/**
 * The way a seat at (x, y) looks at the stage, in degrees clockwise from "up" (0 = towards
 * smaller y). Around an arc it is the line towards the middle of the ellipse; for the other
 * shapes, towards the nearest point of the stage's front edge, so seats right in front look
 * straight ahead and those beside the stage turn in. Without a stage: 0.
 */
export function facingAngle(stage: Stage | undefined, x: number, y: number): number {
  if (!stage) return 0;
  const s = towardsAudience(stage);
  let fx: number;
  let fy: number;
  if (stage.shape === "arc") {
    const a = stage.width / 2;
    fx = -(x - stage.x) / (a * a);
    fy = -(y - stage.y) / (stage.depth * stage.depth);
  } else {
    fx = Math.min(Math.max(x, stage.x - stage.width / 2), stage.x + stage.width / 2) - x;
    fy = stage.y + s * stage.depth - y;
  }
  if (Math.hypot(fx, fy) < 1e-9) return 0;
  const degrees = (Math.atan2(fx, -fy) * 180) / Math.PI;
  return Math.abs(degrees) < 0.5 ? 0 : Math.round(degrees * 10) / 10;
}

/** The box the stage covers. */
export function stageBounds(stage: Stage): { x: number; y: number; width: number; height: number } {
  const y = stage.facing === "down" ? stage.y : stage.y - stage.depth;
  return { x: stage.x - stage.width / 2, y, width: stage.width, height: stage.depth };
}

/** The outline as SVG path data. */
export function stagePath(stage: Stage): string {
  const s = towardsAudience(stage);
  const x0 = stage.x - stage.width / 2;
  const x1 = stage.x + stage.width / 2;
  const back = stage.y;
  const front = stage.y + s * stage.depth;
  if (stage.shape === "arc") return `M${x0} ${back}A${stage.width / 2} ${stage.depth} 0 0 ${s > 0 ? 0 : 1} ${x1} ${back}Z`;
  if (stage.shape === "rect") return `M${x0} ${back}H${x1}V${front}H${x0}Z`;
  const r = Math.min(stage.radius ?? 0, stage.width / 2, stage.depth);
  return `M${x0} ${back}H${x1}V${front - s * r}Q${x1} ${front} ${x1 - r} ${front}H${x0 + r}Q${x0} ${front} ${x0} ${front - s * r}Z`;
}

/** Whether a point lies on the stage (or within `margin` of its edge). */
export function onStage(stage: Stage, x: number, y: number, margin = 0): boolean {
  const into = (y - stage.y) * towardsAudience(stage);
  if (into < -margin) return false;
  if (stage.shape === "arc")
    return ((x - stage.x) / (stage.width / 2 + margin)) ** 2 + (Math.max(into, 0) / (stage.depth + margin)) ** 2 < 1;
  return Math.abs(x - stage.x) < stage.width / 2 + margin && into < stage.depth + margin;
}

/**
 * A point on the curve `distance` cm in front of the stage, `along` cm from its middle
 * (negative = left), measured along the curve so seats stay a seat width apart however
 * round1 it is. The curve is the stage's half-ellipse grown by `distance` on every side.
 */
export function pointAroundStage(stage: Stage, centerX: number, distance: number, along: number): { x: number; y: number } {
  const a = stage.width / 2 + distance;
  const b = stage.depth + distance;
  const theta = thetaAt(a, b, Math.abs(along)) * Math.sign(along);
  return { x: round1(centerX + a * Math.sin(theta)), y: round1(stage.y + towardsAudience(stage) * b * Math.cos(theta)) };
}

const ARC_STEPS = 240;
const ARC_MAX = Math.PI * 0.6;

/**
 * How far along the ellipse (a, b) each step of the angle lies: `walked[i]` is the arc length
 * up to step i. Every seat of a row asks for the same ellipse, so the last one is kept.
 */
let arc: { a: number; b: number; walked: Float64Array } | undefined;

function arcTable(a: number, b: number): Float64Array {
  if (arc?.a === a && arc.b === b) return arc.walked;
  const step = ARC_MAX / ARC_STEPS;
  const walked = new Float64Array(ARC_STEPS + 1);
  for (let i = 0; i < ARC_STEPS; i++) {
    walked[i + 1] = walked[i]! + Math.hypot(a * Math.cos((i + 0.5) * step), b * Math.sin((i + 0.5) * step)) * step;
  }
  arc = { a, b, walked };
  return walked;
}

/** The angle at which the arc from the middle of an ellipse (a, b) is `length` long. */
function thetaAt(a: number, b: number, length: number): number {
  const walked = arcTable(a, b);
  if (length > walked[ARC_STEPS]!) return ARC_MAX;
  // The first step whose end lies at or beyond `length` (binary search).
  let low = 0;
  let high = ARC_STEPS - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (walked[mid + 1]! >= length) high = mid;
    else low = mid + 1;
  }
  const step = ARC_MAX / ARC_STEPS;
  const ds = walked[low + 1]! - walked[low]!;
  return low * step + ((length - walked[low]!) / ds) * step;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

// Rows with a geometry (layout.ts): the seats follow from it. Laying a row out again keeps
// each seat's key, zone and tags by its slot, so tickets and prices stay with the seat.

/** Where each slot sits along the row, from its middle (cm, negative = left). */
export function slotOffsets(g: RowGeometry): number[] {
  const gap = g.aisle && g.aisle.after < g.count ? g.aisle.width : 0;
  const span = (g.count - 1) * g.seatWidth + gap;
  return Array.from({ length: g.count }, (_, i) => -span / 2 + i * g.seatWidth + (gap && i >= g.aisle!.after ? gap : 0));
}

/** The point of a slot (also for slots without a seat, e.g. to put the row letter). */
export function rowPoint(g: RowGeometry, stage: Stage | undefined, along: number): { x: number; y: number } {
  if (g.curve === "stage" && stage) {
    const distance = (g.y - stage.y) * towardsAudience(stage) - stage.depth;
    if (distance > 0) return pointAroundStage(stage, g.x, distance, along);
  }
  return { x: Math.round((g.x + along) * 10) / 10, y: g.y };
}

/**
 * The seats of a row with a geometry. Existing seats keep key, zone and tags by slot; new
 * slots get a key from `newKey` and the zone most seats of the row have.
 */
export function layOutRow(row: Row, stage: Stage | undefined, newKey: () => string, defaultZone?: string): Row {
  const g = row.geometry;
  if (!g) return row;
  const bySlot = new Map(row.seats.filter((s) => s.slot !== undefined).map((s) => [s.slot!, s]));
  const zone = mostCommonZone(row.seats) ?? defaultZone;
  const skip = new Set(g.skip ?? []);
  const offsets = slotOffsets(g);
  const labels = seatNumbers(g.count, g.numbering, g.firstNumber);
  const seats: Seat[] = [];
  for (let slot = 0; slot < g.count; slot++) {
    if (skip.has(slot)) continue;
    const old = bySlot.get(slot);
    const p = rowPoint(g, stage, offsets[slot]!);
    // The next seat is no neighbour across the aisle or a skipped slot (when there is one).
    const next = slot + 1;
    let later = next;
    while (later < g.count && skip.has(later)) later++;
    const broken = later < g.count && ((!!g.aisle && next <= g.aisle.after && later >= g.aisle.after) || later > next);
    // A seat that did not move or change is kept as it is: what compares seats by identity
    // (the editor drawing them, the history) then sees only what really changed.
    if (old && old.label === labels[slot] && old.x === p.x && old.y === p.y && !old.aisleAfter === !broken && old.tags?.length !== 0) {
      seats.push(old);
      continue;
    }
    seats.push({
      key: old?.key ?? newKey(),
      label: labels[slot]!,
      x: p.x,
      y: p.y,
      ...(old?.zone ? { zone: old.zone } : !old && zone ? { zone } : {}),
      ...(old?.tags?.length ? { tags: old.tags } : {}),
      ...(broken ? { aisleAfter: true } : {}),
      slot,
    });
  }
  return seats.length === row.seats.length && seats.every((s, i) => s === row.seats[i]) ? row : { ...row, seats };
}

function mostCommonZone(seats: Seat[]): string | undefined {
  const counts = new Map<string, number>();
  for (const s of seats) if (s.zone) counts.set(s.zone, (counts.get(s.zone) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** Every row that curves around the stage, laid out again (after the stage changed). */
export function layOutStageRows(layout: Layout, newKey: () => string): Layout {
  return {
    ...layout,
    sections: layout.sections.map((s) => ({
      ...s,
      groups: s.groups.map((g) => (g.kind === "row" && g.geometry?.curve === "stage" ? layOutRow(g, layout.stage, newKey) : g)),
    })),
  };
}

// Zooming and panning a seat map: the visible part of the plan (an SVG viewBox), in plan
// units. Pure, so the browser component and the tests share it.

export type View = { x: number; y: number; width: number; height: number };

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 8;

/** The whole plan. */
export function fullView(size: { width: number; height: number }): View {
  return { x: 0, y: 0, width: size.width, height: size.height };
}

export function zoomLevel(view: View, size: { width: number }): number {
  return size.width / view.width;
}

/** Keeps the view inside the plan (or centred when it is larger than the plan). */
export function clampView(view: View, size: { width: number; height: number }): View {
  const fit = (start: number, length: number, total: number) =>
    length >= total ? (total - length) / 2 : Math.min(Math.max(start, 0), total - length);
  return { ...view, x: fit(view.x, view.width, size.width), y: fit(view.y, view.height, size.height) };
}

/**
 * Zooms by `factor` (>1 = closer) around `at` (a point in plan units that stays where it
 * is on screen), between MIN_ZOOM and MAX_ZOOM.
 */
export function zoomAt(view: View, factor: number, at: { x: number; y: number }, size: { width: number; height: number }): View {
  const current = zoomLevel(view, size);
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current * factor));
  const scale = current / next;
  const width = view.width * scale;
  const height = view.height * scale;
  return clampView({ x: at.x - (at.x - view.x) * scale, y: at.y - (at.y - view.y) * scale, width, height }, size);
}

/** Moves the view by (dx, dy) plan units. */
export function panBy(view: View, dx: number, dy: number, size: { width: number; height: number }): View {
  return clampView({ ...view, x: view.x + dx, y: view.y + dy }, size);
}

/** The view, moved just enough to show `point` with a margin (keyboard focus). */
export function revealPoint(view: View, point: { x: number; y: number }, margin: number, size: { width: number; height: number }): View {
  const shift = (start: number, length: number, p: number) =>
    p - margin < start ? p - margin : p + margin > start + length ? p + margin - length : start;
  return clampView({ ...view, x: shift(view.x, view.width, point.x), y: shift(view.y, view.height, point.y) }, size);
}

// Moving between seats with the arrow keys: from a seat to the nearest seat in that
// direction on the plan, preferring seats in line over seats diagonally away.

export type Direction = "left" | "right" | "up" | "down";

type KeyedPoint = { key: string; x: number; y: number };

export function nearestSeat<T extends KeyedPoint>(from: KeyedPoint, direction: Direction, seats: readonly T[]): T | null {
  let best: T | null = null;
  let bestScore = Infinity;
  for (const seat of seats) {
    if (seat.key === from.key) continue;
    const dx = seat.x - from.x;
    const dy = seat.y - from.y;
    // Distance along the direction, and how far off to the side.
    const [along, aside] = direction === "left" ? [-dx, dy] : direction === "right" ? [dx, dy] : direction === "up" ? [-dy, dx] : [dy, dx];
    if (along <= 0.5) continue;
    const score = along + Math.abs(aside) * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = seat;
    }
  }
  return best;
}
