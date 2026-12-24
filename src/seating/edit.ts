import { type LocalizedText } from "@/core/text";
import { layOutRow, towardsAudience } from "./geometry";
import {
  DEFAULT_AISLE,
  DEFAULT_ROW_PITCH,
  DEFAULT_SEAT_WIDTH,
  emptyLayout,
  type Group,
  type Layout,
  MAX_SIZE,
  type Numbering,
  type Row,
  type RowGeometry,
  type Seat,
  type Section,
  type Shape,
  type Stage,
  type Table,
} from "./layout";
import { newKey, contentBounds, ceilGrid, allGroups, snap, moveInside, GRID, union, itemBounds, moveItems } from "./items";

/** Keys for a throwaway preview: unique within it, no randomness. */
function previewKeys() {
  let n = 0;
  return (prefix: string) => `preview-${prefix}-${n++}`;
}
const DEFAULT_SECTION = "zaal";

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
