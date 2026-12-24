import { type LocalizedText } from "@/core/text";
import { layOutRow, layOutStageRows, rowPoint, seatNumbers, slotOffsets, stageBounds, towardsAudience } from "./geometry";
import {
  type Box,
  DEFAULT_AISLE,
  DEFAULT_ROW_PITCH,
  DEFAULT_SEAT_WIDTH,
  emptyLayout,
  type Group,
  type Layout,
  MAX_SIZE,
  type Numbering,
  NUMBERINGS,
  type Row,
  type RowGeometry,
  SEAT_HIT,
  SEAT_RADIUS,
  SEAT_TAGS,
  type Seat,
  type SeatStyle,
  type SeatTag,
  type Section,
  type Shape,
  type Stage,
  type Table,
  type Zone,
} from "./layout";

// Editing a seating plan: every change is a pure function from one layout to
// the next, so the editor can keep a history (undo) and the tests need no browser.

/** A new stable key: random, never derived from a label (design doc 03 §seat). */
export function newKey(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return `${prefix}-${Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("")}`;
}

/** Keys for a throwaway preview: unique within it, no randomness. */
function previewKeys() {
  let n = 0;
  return (prefix: string) => `preview-${prefix}-${n++}`;
}

/** Snapping grid: 10 cm. */
export const GRID = 10;
const DEFAULT_SECTION = "zaal";

export const snap = (v: number) => Math.round(v / GRID) * GRID;

/** The layout with at least one section (the editor adds to the first one). */
export function ensureSection(layout: Layout): { layout: Layout; section: Section } {
  if (layout.sections[0]) return { layout, section: layout.sections[0] };
  const section: Section = { key: DEFAULT_SECTION, label: { nl: "Zaal", en: "Hall" }, groups: [] };
  return { layout: { ...layout, sections: [section] }, section };
}

/** Adds groups to the first section. */
function addGroups(layout: Layout, groups: Section["groups"]): Layout {
  const { layout: withSection } = ensureSection(layout);
  return {
    ...withSection,
    sections: withSection.sections.map((s, i) => (i === 0 ? { ...s, groups: [...s.groups, ...groups] } : s)),
  };
}

const firstZone = (layout: Layout) => layout.zones[0]?.key;

/** "A" → "B", "Z" → "AA": the next label after the rows that exist. */
export function nextRowLabel(layout: Layout): string {
  const labels = layout.sections.flatMap((s) => s.groups.filter((g) => g.kind === "row").map((g) => g.label.toUpperCase()));
  const letters = labels.filter((l) => /^[A-Z]+$/.test(l));
  if (letters.length === 0) return "A";
  const toNumber = (l: string) => [...l].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  const toLetters = (n: number): string => (n <= 0 ? "" : toLetters(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)));
  return toLetters(Math.max(...letters.map(toNumber)) + 1);
}

/** The sizes new rows get: the plan's own, else the usual ones. */
export function rowDefaults(layout: Layout): { seatWidth: number; rowPitch: number } {
  return layout.defaults ?? { seatWidth: DEFAULT_SEAT_WIDTH, rowPitch: DEFAULT_ROW_PITCH };
}

export type RowInput = {
  label: string;
  count: number;
  numbering: Numbering;
  firstNumber?: number;
  /** The middle of the row. */
  center: { x: number; y: number };
  /** Default: the plan's seat width. */
  seatWidth?: number;
  /** Straight (default) or parallel to the stage front. */
  curve?: RowGeometry["curve"];
  /** After this many seats (from the left), an aisle of `aisleWidth` (default 120 cm). */
  aisleAfter?: number;
  aisleWidth?: number;
};

function rowGeometry(layout: Layout, input: RowInput): RowGeometry {
  const count = Math.min(Math.max(1, Math.floor(input.count)), 200);
  return {
    x: input.center.x,
    y: input.center.y,
    count,
    seatWidth: input.seatWidth ?? rowDefaults(layout).seatWidth,
    curve: input.curve ?? "straight",
    ...(input.aisleAfter && input.aisleAfter < count
      ? { aisle: { after: input.aisleAfter, width: input.aisleWidth ?? DEFAULT_AISLE } }
      : {}),
    numbering: input.numbering,
    firstNumber: input.firstNumber ?? 1,
  };
}

/**
 * A row laid out from its geometry; its seats get the first zone. A `preview` is the same row
 * for drawing only (temporary keys, the plan does not grow): cheap enough to follow the pointer.
 */
export function addRow(layout: Layout, input: RowInput, preview = false): { layout: Layout; key: string } {
  const make = preview ? previewKeys() : newKey;
  const key = make("row");
  const row = layOutRow(
    { kind: "row", key, label: input.label, geometry: rowGeometry(layout, input), seats: [] },
    layout.stage,
    () => make("s"),
    firstZone(layout),
  );
  const added = addGroups(layout, [row]);
  return { key, layout: preview ? added : growToFit(added) };
}

/** A larger plan when something now reaches past its right or bottom edge (1 m room). */
function growToFit(layout: Layout): Layout {
  const box = contentBounds(layout);
  if (!box) return layout;
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  if (right <= layout.width && bottom <= layout.height) return layout;
  return {
    ...layout,
    width: right > layout.width ? Math.min(ceilGrid(right + 100), MAX_SIZE) : layout.width,
    height: bottom > layout.height ? Math.min(ceilGrid(bottom + 100), MAX_SIZE) : layout.height,
  };
}

export type BlockInput = {
  rows: number;
  count: number;
  /** Default: the plan's row pitch and seat width. */
  pitch?: number;
  seatWidth?: number;
  curve: RowGeometry["curve"];
  middleAisle: boolean;
  numbering: Numbering;
  /** The middle of the first row; default: centred on the stage, behind the last row. */
  start?: { x: number; y: number };
};

/**
 * Several rows at once, one row pitch apart, moving away from the stage: by default right
 * behind the rows there are (or in front of the stage), named on from the last row letter.
 */
export function addRowBlock(layout: Layout, input: BlockInput): { layout: Layout; keys: string[] } {
  const d = rowDefaults(layout);
  const pitch = input.pitch ?? d.rowPitch;
  const dir = layout.stage ? towardsAudience(layout.stage) : 1;
  const start = input.start ?? blockStart(layout, pitch, dir);
  const keys: string[] = [];
  let next = layout;
  for (let i = 0; i < Math.min(Math.max(1, Math.floor(input.rows)), 100); i++) {
    const added = addRow(next, {
      label: nextRowLabel(next),
      count: input.count,
      numbering: input.numbering,
      center: { x: start.x, y: start.y + dir * i * pitch },
      seatWidth: input.seatWidth ?? d.seatWidth,
      curve: input.curve,
      aisleAfter: input.middleAisle && input.count > 1 ? Math.ceil(input.count / 2) : undefined,
    });
    next = added.layout;
    keys.push(added.key);
  }
  return { layout: next, keys };
}

function blockStart(layout: Layout, pitch: number, dir: number): { x: number; y: number } {
  const stage = layout.stage;
  const x = stage?.x ?? layout.width / 2;
  const rows = allGroups(layout).filter((g): g is Row => g.kind === "row" && g.seats.length > 0);
  if (rows.length) {
    const ys = rows.map((r) => r.geometry?.y ?? r.seats[0]!.y);
    return { x, y: snap((dir > 0 ? Math.max(...ys) : Math.min(...ys)) + dir * pitch) };
  }
  if (stage) return { x, y: snap(stage.y + dir * (stage.depth + 160)) };
  return { x, y: snap(layout.height / 4) };
}

export type TableInput = {
  label: string;
  type: "rect" | "round";
  seats: number;
  center: { x: number; y: number };
  width?: number;
  height?: number;
};

/**
 * A table with seats around it, labelled like the toneelschool's tickets: "J1", "J2", ….
 * Round: evenly around, starting at the top. Rectangular: along the two long sides.
 */
export function addTable(layout: Layout, input: TableInput, preview = false): { layout: Layout; key: string } {
  const make = preview ? previewKeys() : newKey;
  const n = Math.max(1, Math.floor(input.seats));
  const round = input.type === "round";
  const width = input.width ?? (round ? Math.max(90, Math.round((n * 60) / Math.PI)) : Math.max(120, Math.ceil(n / 2) * 60));
  const height = input.height ?? (round ? width : 80);
  const { x: cx, y: cy } = input.center;
  const positions: { x: number; y: number }[] = [];
  if (round) {
    const r = Math.max(width, height) / 2 + 35;
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
      positions.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
  } else {
    const top = Math.ceil(n / 2);
    const bottom = n - top;
    const along = (count: number, y: number) =>
      Array.from({ length: count }, (_, i) => ({ x: cx - width / 2 + (width * (i + 0.5)) / count, y }));
    positions.push(...along(top, cy - height / 2 - 35), ...along(bottom, cy + height / 2 + 35));
  }
  const zone = firstZone(layout);
  const key = make("table");
  const table: Table = {
    kind: "table",
    key,
    label: input.label,
    shape: { type: input.type, x: snap(cx - width / 2), y: snap(cy - height / 2), width, height },
    seats: positions.map((p, i) => ({
      key: make("s"),
      label: `${input.label}${i + 1}`,
      x: Math.round(p.x),
      y: Math.round(p.y),
      ...(zone ? { zone } : {}),
    })),
  };
  return { key, layout: moveInside(addGroups(layout, [table]), key) };
}

export function addShape(
  layout: Layout,
  input: { type: Shape["type"]; role: Shape["role"]; label?: LocalizedText; x: number; y: number; width: number; height: number },
): { layout: Layout; key: string } {
  const key = newKey("shape");
  return { key, layout: moveInside({ ...layout, shapes: [...layout.shapes, { key, ...input }] }, key) };
}

/** The key the stage has as an item (it is not a group or shape). */
export const STAGE_KEY = "stage";

// A layout is never changed in place, so what is worked out from one stays valid for as long as
// it lives: the item behind a key, and its box. Callers that ask for every item (snap lines,
// distances) then no longer search the whole plan once per item.
const itemsByKey = new WeakMap<Layout, Map<string, Group | Shape>>();
const boxesByKey = new WeakMap<Layout, Map<string, Box | null>>();

function itemIndex(layout: Layout): Map<string, Group | Shape> {
  let index = itemsByKey.get(layout);
  if (!index) {
    index = new Map<string, Group | Shape>();
    for (const shape of layout.shapes) index.set(shape.key, shape);
    for (const section of layout.sections) for (const group of section.groups) index.set(group.key, group);
    itemsByKey.set(layout, index);
  }
  return index;
}

/** The area an item (group, shape or the stage) covers, seats included. */
export function itemBounds(layout: Layout, key: string): Box | null {
  let boxes = boxesByKey.get(layout);
  if (!boxes) boxesByKey.set(layout, (boxes = new Map()));
  if (!boxes.has(key)) boxes.set(key, measureItem(layout, key));
  return boxes.get(key)!;
}

function measureItem(layout: Layout, key: string): Box | null {
  if (key === STAGE_KEY) return layout.stage ? stageBounds(layout.stage) : null;
  const item = itemIndex(layout).get(key);
  if (!item) return null;
  if (!("kind" in item)) return { x: item.x, y: item.y, width: item.width, height: item.height };
  const r = SEAT_RADIUS;
  const xs = item.seats.flatMap((s) => [s.x - r, s.x + r]);
  const ys = item.seats.flatMap((s) => [s.y - r, s.y + r]);
  if (item.kind === "table") {
    xs.push(item.shape.x, item.shape.x + item.shape.width);
    ys.push(item.shape.y, item.shape.y + item.shape.height);
  }
  if (xs.length === 0) return null;
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Every item key: groups (rows, tables), shapes and the stage. */
export function itemKeys(layout: Layout): string[] {
  return [
    ...layout.sections.flatMap((s) => s.groups.map((g) => g.key)),
    ...layout.shapes.map((s) => s.key),
    ...(layout.stage ? [STAGE_KEY] : []),
  ];
}

/**
 * Moves the items by (dx, dy), but never outside the plan: the move is shortened so the
 * whole selection stays inside.
 */
export function moveItems(layout: Layout, keys: ReadonlySet<string>, dx: number, dy: number): Layout {
  const boxes = [...keys].map((k) => itemBounds(layout, k)).filter((b): b is Box => b !== null);
  if (boxes.length === 0) return layout;
  const minX = Math.min(...boxes.map((b) => b.x));
  const minY = Math.min(...boxes.map((b) => b.y));
  const maxX = Math.max(...boxes.map((b) => b.x + b.width));
  const maxY = Math.max(...boxes.map((b) => b.y + b.height));
  const mx = Math.min(Math.max(dx, -minX), layout.width - maxX);
  const my = Math.min(Math.max(dy, -minY), layout.height - maxY);
  if (mx === 0 && my === 0) return layout;
  const moved = shiftItems(layout, (key) => keys.has(key), mx, my);
  // Rows around the stage follow it.
  return keys.has(STAGE_KEY) ? layOutStageRows(moved, () => newKey("s")) : moved;
}

/** An item placed over the edge, moved back inside the plan. */
const moveInside = (layout: Layout, key: string) => moveItems(layout, new Set([key]), 0, 0);

/** Moves what `pick` chooses by (dx, dy), geometry included, without any check (to the millimetre). */
function shiftItems(layout: Layout, pick: (key: string) => boolean, dx: number, dy: number): Layout {
  const at = <T extends { x: number; y: number }>(p: T): T => ({
    ...p,
    x: Math.round((p.x + dx) * 10) / 10,
    y: Math.round((p.y + dy) * 10) / 10,
  });
  return {
    ...layout,
    ...(layout.stage && pick(STAGE_KEY) ? { stage: at(layout.stage) } : {}),
    shapes: layout.shapes.map((s) => (pick(s.key) ? at(s) : s)),
    sections: layout.sections.map((section) => ({
      ...section,
      groups: section.groups.map((g) => {
        if (!pick(g.key)) return g;
        if (g.kind === "row") return { ...g, ...(g.geometry ? { geometry: at(g.geometry) } : {}), seats: g.seats.map(at) };
        return { ...g, shape: at(g.shape), seats: g.seats.map(at) };
      }),
    })),
  };
}

export function deleteItems(layout: Layout, keys: ReadonlySet<string>): Layout {
  return {
    ...(keys.has(STAGE_KEY) ? omit(layout, "stage") : layout),
    shapes: layout.shapes.filter((s) => !keys.has(s.key)),
    sections: layout.sections.map((section) => ({ ...section, groups: section.groups.filter((g) => !keys.has(g.key)) })),
  };
}

/** The item under a point (plan units), topmost first: seats/tables before shapes. */
export function itemAt(layout: Layout, point: { x: number; y: number }): string | null {
  const groups = layout.sections.flatMap((s) => s.groups).reverse();
  for (const group of groups) {
    if (group.seats.some((s) => Math.hypot(s.x - point.x, s.y - point.y) <= SEAT_HIT)) return group.key;
    if (group.kind === "table") {
      const { x, y, width, height } = group.shape;
      if (point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height) return group.key;
    }
  }
  for (const shape of [...layout.shapes].reverse()) {
    if (point.x >= shape.x && point.x <= shape.x + shape.width && point.y >= shape.y && point.y <= shape.y + shape.height) return shape.key;
  }
  if (layout.stage) {
    const b = stageBounds(layout.stage);
    if (point.x >= b.x && point.x <= b.x + b.width && point.y >= b.y && point.y <= b.y + b.height) return STAGE_KEY;
  }
  return null;
}

export type HallTemplate = {
  rows: number;
  seatsPerRow: number;
  /** A middle aisle: seats are split in two halves. */
  middleAisle: boolean;
  stage: "top" | "bottom";
  numbering: Numbering;
};

/**
 * A rectangular hall in real sizes: a stage, rows A, B, … (A nearest to it) at the usual
 * seat width and row pitch, one zone; the plan just large enough. A start for most theatre
 * halls; everything can be changed afterwards.
 */
export function rectangularHall(template: HallTemplate): Layout {
  const rows = Math.min(Math.max(1, Math.floor(template.rows)), 100);
  const perRow = Math.min(Math.max(1, Math.floor(template.seatsPerRow)), 100);
  const margin = 100;
  const aisleAfter = template.middleAisle && perRow > 1 ? Math.ceil(perRow / 2) : undefined;
  const rowWidth = perRow * DEFAULT_SEAT_WIDTH + (aisleAfter ? DEFAULT_AISLE : 0);
  const width = snap(Math.max(600, rowWidth + margin * 2 + 120));
  const stageDepth = 300;
  const firstRow = 200;
  const height = snap(margin * 2 + stageDepth + firstRow + (rows - 1) * DEFAULT_ROW_PITCH + 60);
  const top = template.stage === "top";
  const stage: Stage = {
    shape: "rect",
    x: width / 2,
    y: top ? margin : height - margin,
    width: Math.min(snap(rowWidth * 0.8), width - margin * 2),
    depth: stageDepth,
    facing: top ? "down" : "up",
    label: { nl: "Podium", en: "Stage" },
  };
  const layout: Layout = {
    ...emptyLayout(width, height),
    zones: [{ key: "standaard", name: { nl: "Standaard", en: "Standard" }, color: "#0e5a66" }],
    stage,
  };
  return addRowBlock(layout, {
    rows,
    count: perRow,
    curve: "straight",
    middleAisle: !!aisleAfter,
    numbering: template.numbering,
    start: { x: width / 2, y: stage.y + towardsAudience(stage) * (stageDepth + firstRow) },
  }).layout;
}

// ── Step 10b: changing what is there ──────────────────────────────────────────────────────

const allGroups = (layout: Layout) => layout.sections.flatMap((s) => s.groups);

export function findGroup(layout: Layout, key: string): Group | undefined {
  const item = itemIndex(layout).get(key);
  return item && "kind" in item ? item : undefined;
}

function mapGroups(layout: Layout, fn: (group: Group) => Group | null): Layout {
  return {
    ...layout,
    sections: layout.sections.map((s) => ({ ...s, groups: s.groups.map(fn).filter((g): g is Group => g !== null) })),
  };
}

function mapGroup(layout: Layout, key: string, fn: (group: Group) => Group): Layout {
  return mapGroups(layout, (g) => (g.key === key ? fn(g) : g));
}

function mapSeats(layout: Layout, keys: ReadonlySet<string>, fn: (seat: Seat) => Seat): Layout {
  return mapGroups(layout, (g) =>
    g.seats.some((s) => keys.has(s.key)) ? { ...g, seats: g.seats.map((s) => (keys.has(s.key) ? fn(s) : s)) } : g,
  );
}

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

/** A copy without one optional field (absent, not undefined: the JSON stays clean). */
function omit<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const copy = { ...value };
  delete copy[key];
  return copy;
}

/** Next free letter for a new table: tables are labelled A, B, … (like the toneelschool). */
export function nextTableLabel(layout: Layout): string {
  const used = new Set(
    allGroups(layout)
      .filter((g) => g.kind === "table")
      .map((g) => g.label.toUpperCase()),
  );
  for (let i = 0; i < 26; i++) {
    const letter = String.fromCharCode(65 + i);
    if (!used.has(letter)) return letter;
  }
  for (let i = 1; ; i++) if (!used.has(`T${i}`)) return `T${i}`;
}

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

/** The common area of some boxes. */
function union(boxes: (Box | null)[]): Box | null {
  const found = boxes.filter((b): b is Box => b !== null);
  if (found.length === 0) return null;
  const x = Math.min(...found.map((b) => b.x));
  const y = Math.min(...found.map((b) => b.y));
  return { x, y, width: Math.max(...found.map((b) => b.x + b.width)) - x, height: Math.max(...found.map((b) => b.y + b.height)) - y };
}

/**
 * Copies of the items with new keys, just below the originals (or as close as the plan
 * allows). Rows and tables get the next free label, so the copy can be used as it is.
 */
export function duplicateItems(layout: Layout, keys: ReadonlySet<string>): { layout: Layout; keys: Set<string> } {
  const box = union([...keys].map((k) => itemBounds(layout, k)));
  if (!box) return { layout, keys: new Set() };
  const copies = new Set<string>();
  let next = layout;
  const copySeats = (seats: Seat[], label: (s: Seat) => string) => seats.map((s) => ({ ...s, key: newKey("s"), label: label(s) }));
  for (const [i, section] of layout.sections.entries()) {
    for (const g of section.groups.filter((g) => keys.has(g.key))) {
      const key = newKey(g.kind);
      const copy: Group =
        g.kind === "row"
          ? { ...g, key, label: nextRowLabel(next), seats: copySeats(g.seats, (s) => s.label) }
          : (() => {
              const label = nextTableLabel(next);
              const old = new RegExp(`^${g.label.replace(/[^A-Za-z0-9]/g, "\\$&")}(\\d+)$`);
              return { ...g, key, label, shape: { ...g.shape }, seats: copySeats(g.seats, (s) => s.label.replace(old, `${label}$1`)) };
            })();
      copies.add(key);
      next = { ...next, sections: next.sections.map((s, j) => (j === i ? { ...s, groups: [...s.groups, copy] } : s)) };
    }
  }
  for (const s of layout.shapes.filter((s) => keys.has(s.key))) {
    const key = newKey("shape");
    copies.add(key);
    next = { ...next, shapes: [...next.shapes, { ...s, key }] };
  }
  return { layout: moveItems(next, copies, 0, snap(box.height + 2 * GRID)), keys: copies };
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

// Seats

/** The seat keys of some items (rows and tables). */
export function seatKeysOf(layout: Layout, keys: ReadonlySet<string>): string[] {
  return allGroups(layout)
    .filter((g) => keys.has(g.key))
    .flatMap((g) => g.seats.map((s) => s.key));
}

/** The rows and tables the seats belong to. */
export function groupsOfSeats(layout: Layout, seatKeys: ReadonlySet<string>): string[] {
  return allGroups(layout)
    .filter((g) => g.seats.some((s) => seatKeys.has(s.key)))
    .map((g) => g.key);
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

/** The seat under a point, topmost first. */
export function seatAt(layout: Layout, point: { x: number; y: number }): string | null {
  const seats = allGroups(layout)
    .flatMap((g) => g.seats)
    .reverse();
  return seats.find((s) => Math.hypot(s.x - point.x, s.y - point.y) <= SEAT_HIT)?.key ?? null;
}

const inBox = (p: { x: number; y: number }, b: Box) => p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
const overlaps = (a: Box, b: Box) => a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;

/** Seats whose center lies inside the box. */
export function seatsInBox(layout: Layout, box: Box): string[] {
  return allGroups(layout).flatMap((g) => g.seats.filter((s) => inBox(s, box)).map((s) => s.key));
}

/** Items (rows, tables, shapes) that touch the box. */
export function itemsInBox(layout: Layout, box: Box): string[] {
  return itemKeys(layout).filter((k) => {
    const b = itemBounds(layout, k);
    return b !== null && overlaps(b, box);
  });
}

/**
 * Moves single seats (to straighten an odd row, say), never outside the plan. A row with a
 * geometry keeps its seats where they are now and stops being laid out from it.
 */
export function moveSeats(layout: Layout, seatKeys: ReadonlySet<string>, dx: number, dy: number): Layout {
  const seats = allGroups(layout)
    .flatMap((g) => g.seats)
    .filter((s) => seatKeys.has(s.key));
  if (seats.length === 0) return layout;
  const mx = clamp(dx, -Math.min(...seats.map((s) => s.x)), layout.width - Math.max(...seats.map((s) => s.x)));
  const my = clamp(dy, -Math.min(...seats.map((s) => s.y)), layout.height - Math.max(...seats.map((s) => s.y)));
  if (mx === 0 && my === 0) return layout;
  const moved = mapSeats(layout, seatKeys, (s) => ({ ...s, x: s.x + mx, y: s.y + my }));
  return mapGroups(moved, (g) => (g.kind === "row" && g.geometry && g.seats.some((s) => seatKeys.has(s.key)) ? omit(g, "geometry") : g));
}

/**
 * Removes single seats. Where a seat leaves a gap in a row, the row is broken there (the
 * seats on either side are no longer neighbours); a row without seats goes too.
 */
export function deleteSeats(layout: Layout, seatKeys: ReadonlySet<string>): Layout {
  return mapGroups(layout, (g) => {
    if (!g.seats.some((s) => seatKeys.has(s.key))) return g;
    if (g.kind === "table") return { ...g, seats: g.seats.filter((s) => !seatKeys.has(s.key)) };
    if (g.geometry) {
      // The slot stays empty (a pillar): numbering and neighbours follow from the geometry.
      const gone = g.seats.filter((s) => seatKeys.has(s.key) && s.slot !== undefined).map((s) => s.slot!);
      const skip = [...new Set([...(g.geometry.skip ?? []), ...gone])].sort((a, b) => a - b);
      const row = layOutRow(
        { ...g, geometry: { ...g.geometry, skip }, seats: g.seats.filter((s) => !seatKeys.has(s.key)) },
        layout.stage,
        () => newKey("s"),
      );
      return row.seats.length ? row : null;
    }
    const seats: Seat[] = [];
    for (const [i, s] of g.seats.entries()) {
      if (!seatKeys.has(s.key)) {
        seats.push({ ...s });
        continue;
      }
      const previous = seats.at(-1);
      if (previous && i < g.seats.length - 1 && g.seats.slice(i + 1).some((n) => !seatKeys.has(n.key))) previous.aisleAfter = true;
    }
    return seats.length ? { ...g, seats } : null;
  });
}

// The plan itself

/** The area everything on the plan covers. */
export function contentBounds(layout: Layout): Box | null {
  return union(itemKeys(layout).map((k) => itemBounds(layout, k)));
}

const MIN_PLAN = 100;
const ceilGrid = (v: number) => Math.ceil(v / GRID) * GRID;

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
