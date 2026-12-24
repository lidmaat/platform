import { type LocalizedText } from "@/core/text";
import { layOutRow, layOutStageRows, rowPoint, seatNumbers, slotOffsets } from "./geometry";
import {
  DEFAULT_AISLE,
  type Layout,
  MAX_SIZE,
  type Numbering,
  NUMBERINGS,
  type Row,
  type RowGeometry,
  SEAT_TAGS,
  type SeatStyle,
  type SeatTag,
  type Shape,
  type Stage,
  type Zone,
} from "./layout";
import {
  newKey,
  contentBounds,
  ceilGrid,
  allGroups,
  snap,
  mapGroup,
  clamp,
  findGroup,
  GRID,
  mapGroups,
  omit,
  mapSeats,
  shiftItems,
} from "./items";
import { rowDefaults } from "./edit";

/** Where a seat sits along its row: -1 at the left end, 1 at the right end. */
function rowFrame(row: Row) {
  const sorted = [...row.seats].sort((a, b) => a.x - b.x);
  const left = sorted[0];
  const right = sorted.at(-1);
  if (!left || !right || right.x === left.x) return null;
  return {
    t: (x: number) => (2 * (x - left.x)) / (right.x - left.x) - 1,
    // The line between the two end seats: a tilted row stays tilted.
    base: (x: number) => left.y + ((right.y - left.y) * (x - left.x)) / (right.x - left.x),
  };
}

/** How much a row bends: the middle sits this much lower than its ends (negative: higher). */
export function rowCurve(row: Row): number {
  const frame = rowFrame(row);
  if (!frame || row.seats.length < 3) return 0;
  const middle = row.seats.reduce((best, s) => (Math.abs(frame.t(s.x)) < Math.abs(frame.t(best.x)) ? s : best));
  const t = frame.t(middle.x);
  return Math.round((middle.y - frame.base(middle.x)) / (1 - t * t));
}

/** Bends a row without a geometry along an arc; seats keep their place left to right. */
export function curveRow(layout: Layout, key: string, curve: number): Layout {
  return mapGroup(layout, key, (g) => {
    const frame = g.kind === "row" ? rowFrame(g) : null;
    if (!frame) return g;
    return {
      ...g,
      seats: g.seats.map((s) => {
        const t = frame.t(s.x);
        return { ...s, y: clamp(Math.round(frame.base(s.x) + curve * (1 - t * t)), 0, layout.height) };
      }),
    };
  });
}

/** Which numbering a row has now, if it has one of ours. */
export function rowNumbering(row: Row): { numbering: Numbering; first: number } | null {
  const labels = [...row.seats].sort((a, b) => a.x - b.x).map((s) => s.label);
  const numbers = labels.map(Number);
  if (labels.length === 0 || numbers.some((n) => !Number.isInteger(n))) return null;
  const first = Math.min(...numbers);
  const numbering = NUMBERINGS.find((n) => seatNumbers(labels.length, n, first).join() === labels.join());
  return numbering ? { numbering, first } : null;
}

/** New seat numbers for a row, left to right as drawn. Seat keys stay. */
export function renumberRow(layout: Layout, key: string, numbering: Numbering, first = 1): Layout {
  const group = findGroup(layout, key);
  if (group?.kind === "row" && group.geometry) return updateRowGeometry(layout, key, { numbering, firstNumber: first });
  return mapGroup(layout, key, (g) => {
    if (g.kind !== "row") return g;
    const order = g.seats.map((s, i) => ({ s, i })).sort((a, b) => a.s.x - b.s.x);
    const numbers = seatNumbers(g.seats.length, numbering, first);
    const labels = new Map(order.map(({ s }, i) => [s.key, numbers[i]]));
    return { ...g, seats: g.seats.map((s) => ({ ...s, label: labels.get(s.key) ?? s.label })) };
  });
}

/** New seat labels for a table: its letter plus a number, in the seats' order. */
export function renumberTable(layout: Layout, key: string, first = 1): Layout {
  return mapGroup(layout, key, (g) =>
    g.kind === "table" ? { ...g, seats: g.seats.map((s, i) => ({ ...s, label: `${g.label}${first + i}` })) } : g,
  );
}

/**
 * A row or table under another label. At a table, seats named after the table ("J5")
 * follow: they become "K5".
 */
export function relabelGroup(layout: Layout, key: string, label: string): Layout {
  const next = label.trim();
  if (!next) return layout;
  return mapGroup(layout, key, (g) => {
    if (g.kind === "row") return { ...g, label: next };
    const old = new RegExp(`^${g.label.replace(/[^A-Za-z0-9]/g, "\\$&")}(\\d+)$`);
    return { ...g, label: next, seats: g.seats.map((s) => ({ ...s, label: s.label.replace(old, `${next}$1`) })) };
  });
}

export type ShapePatch = Partial<Pick<Shape, "type" | "role" | "width" | "height">> & { label?: LocalizedText | null };

/** Changes a shape; it stays inside the plan and at least one grid step large. */
export function updateShape(layout: Layout, key: string, patch: ShapePatch): Layout {
  return {
    ...layout,
    shapes: layout.shapes.map((s) => {
      if (s.key !== key) return s;
      const { label, ...rest } = patch;
      const next: Shape = { ...s, ...rest };
      if (label === null) delete next.label;
      else if (label) next.label = label;
      next.width = clamp(Math.round(next.width), GRID, layout.width - next.x);
      next.height = clamp(Math.round(next.height), GRID, layout.height - next.y);
      return next;
    }),
  };
}

// Zones

/** Colors for new zones, in order; all readable with white text on them. */
export const ZONE_COLORS = ["#0e5a66", "#b45309", "#7c3aed", "#be123c", "#15803d", "#1d4ed8", "#475569", "#a21caf"];

export function addZone(layout: Layout, name: LocalizedText, color?: string): { layout: Layout; key: string } {
  const key = newKey("zone");
  const used = new Set(layout.zones.map((z) => z.color));
  const pick = color ?? ZONE_COLORS.find((c) => !used.has(c)) ?? ZONE_COLORS[layout.zones.length % ZONE_COLORS.length]!;
  return { key, layout: { ...layout, zones: [...layout.zones, { key, name, color: pick }] } };
}

export function updateZone(layout: Layout, key: string, patch: Partial<Pick<Zone, "name" | "color">>): Layout {
  return { ...layout, zones: layout.zones.map((z) => (z.key === key ? { ...z, ...patch } : z)) };
}

/** Removes a zone; its seats have no zone afterwards (and must get one before use). */
export function deleteZone(layout: Layout, key: string): Layout {
  const stripped = mapGroups(layout, (g) =>
    g.seats.some((s) => s.zone === key)
      ? {
          ...g,
          seats: g.seats.map((s) => (s.zone === key ? omit(s, "zone") : s)),
        }
      : g,
  );
  return { ...stripped, zones: stripped.zones.filter((z) => z.key !== key) };
}

export function setSeatZone(layout: Layout, seatKeys: ReadonlySet<string>, zone: string | null): Layout {
  return mapSeats(layout, seatKeys, (s) => (zone ? { ...s, zone } : omit(s, "zone")));
}

export function setSeatTag(layout: Layout, seatKeys: ReadonlySet<string>, tag: SeatTag, on: boolean): Layout {
  return mapSeats(layout, seatKeys, (s) => {
    const tags = SEAT_TAGS.filter((t) => (t === tag ? on : (s.tags ?? []).includes(t)));
    return tags.length ? { ...s, tags } : omit(s, "tags");
  });
}

const MIN_PLAN = 100;

/** A new plan size; never so small that something falls off. */
export function resizePlan(layout: Layout, width: number, height: number): Layout {
  const box = contentBounds(layout);
  const minW = Math.max(MIN_PLAN, box ? ceilGrid(box.x + box.width) : 0);
  const minH = Math.max(MIN_PLAN, box ? ceilGrid(box.y + box.height) : 0);
  return { ...layout, width: clamp(Math.round(width), minW, MAX_SIZE), height: clamp(Math.round(height), minH, MAX_SIZE) };
}

/** Moves everything by (dx, dy) without any check; only for fitPlan. */
function translate(layout: Layout, dx: number, dy: number): Layout {
  return shiftItems(layout, () => true, dx, dy);
}

/** The plan exactly around what is on it, with `margin` free space on every side. */
export function fitPlan(layout: Layout, margin = 60): Layout {
  const box = contentBounds(layout);
  if (!box) return layout;
  const dx = snap(margin - box.x);
  const dy = snap(margin - box.y);
  const moved = translate(layout, dx, dy);
  return {
    ...moved,
    width: clamp(ceilGrid(box.x + dx + box.width + margin), MIN_PLAN, MAX_SIZE),
    height: clamp(ceilGrid(box.y + dy + box.height + margin), MIN_PLAN, MAX_SIZE),
  };
}

// ── Step 10e: rows from a geometry, the stage, sizes ─────────────────────────────────────

/** Changes how a row is laid out (count, seat width, curve, aisle, numbering, place). */
export function updateRowGeometry(
  layout: Layout,
  key: string,
  patch: Omit<Partial<RowGeometry>, "aisle"> & { aisle?: RowGeometry["aisle"] | null },
): Layout {
  return mapGroup(layout, key, (g) => {
    if (g.kind !== "row" || !g.geometry) return g;
    const { aisle, ...rest } = patch;
    let geometry: RowGeometry = { ...g.geometry, ...rest };
    if (aisle === null) geometry = omit(geometry, "aisle");
    else if (aisle) geometry = { ...geometry, aisle };
    geometry.count = clamp(Math.round(geometry.count), 1, 200);
    if (geometry.aisle && geometry.aisle.after >= geometry.count) geometry = omit(geometry, "aisle");
    if (geometry.skip) geometry.skip = geometry.skip.filter((slot) => slot < geometry.count);
    // Fewer seats: the slots beyond the end go, with their seats.
    const seats = g.seats.filter((s) => s.slot === undefined || s.slot < geometry.count);
    return layOutRow({ ...g, geometry, seats }, layout.stage, () => newKey("s"));
  });
}

/** The usual middle aisle for a row of `count` seats. */
export const middleAisle = (count: number): RowGeometry["aisle"] => ({ after: Math.ceil(count / 2), width: DEFAULT_AISLE });

export type StageInput = Pick<Stage, "shape" | "width" | "depth" | "facing"> & Partial<Pick<Stage, "x" | "y" | "radius" | "label">>;

/** Adds the stage (or replaces it): centred against the top or bottom wall by default. */
export function setStage(layout: Layout, input: StageInput): Layout {
  const stage: Stage = {
    x: input.x ?? layout.width / 2,
    y: input.y ?? (input.facing === "down" ? 0 : layout.height),
    ...input,
    ...(input.shape === "rounded" ? { radius: input.radius ?? 100 } : {}),
  };
  return layOutStageRows({ ...layout, stage }, () => newKey("s"));
}

/** Changes the stage; rows around it follow. Sizes stay within the plan. */
export function updateStage(layout: Layout, patch: Partial<Stage>): Layout {
  if (!layout.stage) return layout;
  const stage = { ...layout.stage, ...patch };
  stage.width = clamp(Math.round(stage.width), 50, layout.width);
  stage.depth = clamp(Math.round(stage.depth), 20, layout.height);
  if (stage.shape === "rounded" && stage.radius === undefined) stage.radius = 100;
  return layOutStageRows({ ...layout, stage }, () => newKey("s"));
}

/** Sizes for new rows (seat width, row pitch). */
export function setRowDefaults(layout: Layout, patch: Partial<{ seatWidth: number; rowPitch: number }>): Layout {
  return { ...layout, defaults: { ...rowDefaults(layout), ...patch } };
}

/** How seats are drawn. */
export function setSeatStyle(layout: Layout, seatStyle: SeatStyle): Layout {
  return { ...layout, seatStyle };
}

/** Empty slots of rows with a geometry (removed seats), where they would be: drawn dashed. */
export function emptySlots(layout: Layout): { rowKey: string; slot: number; x: number; y: number }[] {
  return allGroups(layout).flatMap((g) => {
    if (g.kind !== "row" || !g.geometry?.skip?.length) return [];
    const offsets = slotOffsets(g.geometry);
    return g.geometry.skip
      .filter((slot) => slot < g.geometry!.count)
      .map((slot) => ({ rowKey: g.key, slot, ...rowPoint(g.geometry!, layout.stage, offsets[slot]!) }));
  });
}

/** Puts seats back in empty slots of a row (new keys; the row's zone). */
export function restoreSlots(layout: Layout, rowKey: string, slots: readonly number[]): Layout {
  return mapGroup(layout, rowKey, (g) => {
    if (g.kind !== "row" || !g.geometry) return g;
    const skip = (g.geometry.skip ?? []).filter((s) => !slots.includes(s));
    return layOutRow({ ...g, geometry: skip.length ? { ...g.geometry, skip } : omit(g.geometry, "skip") }, layout.stage, () => newKey("s"));
  });
}
