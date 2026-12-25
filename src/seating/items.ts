import { layOutRow, layOutStageRows, stageBounds } from "./geometry";
import { type Box, type Group, type Layout, SEAT_HIT, SEAT_RADIUS, type Seat, type Shape } from "./layout";

// What is on a seating plan: finding, measuring, moving and removing it. Every change is a pure function from one layout to
// the next, so the editor can keep a history (undo) and the tests need no browser.

/** A new stable key: random, never derived from a label (design doc 03 §seat). */
export function newKey(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return `${prefix}-${Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("")}`;
}

/** Snapping grid: 10 cm. */
export const GRID = 10;

export const snap = (v: number) => Math.round(v / GRID) * GRID;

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
export const moveInside = (layout: Layout, key: string) => moveItems(layout, new Set([key]), 0, 0);

/** Moves what `pick` chooses by (dx, dy), geometry included, without any check (to the millimetre). */
export function shiftItems(layout: Layout, pick: (key: string) => boolean, dx: number, dy: number): Layout {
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

export const allGroups = (layout: Layout) => layout.sections.flatMap((s) => s.groups);

export function findGroup(layout: Layout, key: string): Group | undefined {
  const item = itemIndex(layout).get(key);
  return item && "kind" in item ? item : undefined;
}

export function mapGroups(layout: Layout, fn: (group: Group) => Group | null): Layout {
  return {
    ...layout,
    sections: layout.sections.map((s) => ({ ...s, groups: s.groups.map(fn).filter((g): g is Group => g !== null) })),
  };
}

export function mapGroup(layout: Layout, key: string, fn: (group: Group) => Group): Layout {
  return mapGroups(layout, (g) => (g.key === key ? fn(g) : g));
}

export function mapSeats(layout: Layout, keys: ReadonlySet<string>, fn: (seat: Seat) => Seat): Layout {
  return mapGroups(layout, (g) =>
    g.seats.some((s) => keys.has(s.key)) ? { ...g, seats: g.seats.map((s) => (keys.has(s.key) ? fn(s) : s)) } : g,
  );
}

export const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

/** A copy without one optional field (absent, not undefined: the JSON stays clean). */
export function omit<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const copy = { ...value };
  delete copy[key];
  return copy;
}

/** The common area of some boxes. */
export function union(boxes: (Box | null)[]): Box | null {
  const found = boxes.filter((b): b is Box => b !== null);
  if (found.length === 0) return null;
  const x = Math.min(...found.map((b) => b.x));
  const y = Math.min(...found.map((b) => b.y));
  return { x, y, width: Math.max(...found.map((b) => b.x + b.width)) - x, height: Math.max(...found.map((b) => b.y + b.height)) - y };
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

/** The area everything on the plan covers. */
export function contentBounds(layout: Layout): Box | null {
  return union(itemKeys(layout).map((k) => itemBounds(layout, k)));
}

/** Room around the content for the row letters beside the rows. */
const FRAME_MARGIN = 80;

/** The part of the plan that is in use, with a margin: a small hall drawn on a large sheet is shown large. */
export function contentFrame(layout: Layout): Box {
  const box = contentBounds(layout);
  if (!box) return { x: 0, y: 0, width: layout.width, height: layout.height };
  const x = Math.max(0, box.x - FRAME_MARGIN);
  const y = Math.max(0, box.y - FRAME_MARGIN);
  return {
    x,
    y,
    width: Math.min(layout.width, box.x + box.width + FRAME_MARGIN) - x,
    height: Math.min(layout.height, box.y + box.height + FRAME_MARGIN) - y,
  };
}
export const ceilGrid = (v: number) => Math.ceil(v / GRID) * GRID;
