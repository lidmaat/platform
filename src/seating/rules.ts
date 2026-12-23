import { onStage } from "./geometry";
import { type Group, type Layout, listSeats, MAX_SEATS } from "./layout";

export type LayoutIssue = {
  code:
    | "too_many_seats"
    | "duplicate_key"
    | "duplicate_group_label"
    | "duplicate_seat_label"
    | "unknown_zone"
    | "outside_plan"
    | "overlapping_seats"
    | "on_stage"
    | "no_seats";
  /** Where: e.g. "sections.0.groups.3.seats.5". */
  path: string;
};

/**
 * What is wrong with a plan that has the right shape (LayoutSchema): things a draft may
 * still have, but a plan in use may not. Empty = ready.
 */
export function layoutIssues(layout: Layout): LayoutIssue[] {
  const issues: LayoutIssue[] = [];
  const keys = new Set<string>();
  const zones = new Set(layout.zones.map((z) => z.key));
  let seats = 0;

  const claimKey = (k: string, path: string) => {
    if (keys.has(k)) issues.push({ code: "duplicate_key", path });
    keys.add(k);
  };
  for (const [i, zone] of layout.zones.entries()) claimKey(zone.key, `zones.${i}`);
  for (const [i, shape] of layout.shapes.entries()) claimKey(shape.key, `shapes.${i}`);

  for (const [s, section] of layout.sections.entries()) {
    claimKey(section.key, `sections.${s}`);
    const groupLabels = new Set<string>();
    for (const [g, group] of section.groups.entries()) {
      const path = `sections.${s}.groups.${g}`;
      claimKey(group.key, path);
      const groupLabel = `${group.kind}:${group.label.toLowerCase()}`;
      if (groupLabels.has(groupLabel)) issues.push({ code: "duplicate_group_label", path });
      groupLabels.add(groupLabel);
      const seatLabels = new Set<string>();
      for (const [i, seat] of group.seats.entries()) {
        const seatPath = `${path}.seats.${i}`;
        seats++;
        claimKey(seat.key, seatPath);
        if (seatLabels.has(seat.label.toLowerCase())) issues.push({ code: "duplicate_seat_label", path: seatPath });
        seatLabels.add(seat.label.toLowerCase());
        if (seat.zone && !zones.has(seat.zone)) issues.push({ code: "unknown_zone", path: seatPath });
        if (seat.x < 0 || seat.y < 0 || seat.x > layout.width || seat.y > layout.height)
          issues.push({ code: "outside_plan", path: seatPath });
        else if (layout.stage && onStage(layout.stage, seat.x, seat.y)) issues.push({ code: "on_stage", path: seatPath });
      }
    }
  }
  // Too many seats already makes the plan unusable; checking them all for overlaps is not worth the time.
  if (seats <= MAX_SEATS) issues.push(...overlaps(layout));
  if (seats === 0) issues.push({ code: "no_seats", path: "" });
  if (seats > MAX_SEATS) issues.push({ code: "too_many_seats", path: "" });
  return issues;
}

/** Seat centres closer than this (cm) overlap: a seat is drawn 44 cm wide. */
export const MIN_SEAT_DISTANCE = 30;

/** One issue per seat that lies on top of an earlier one; a grid keeps this fast. */
function overlaps(layout: Layout): LayoutIssue[] {
  const issues: LayoutIssue[] = [];
  const cells = new Map<string, { x: number; y: number }[]>();
  const cell = (x: number, y: number) => `${Math.floor(x / MIN_SEAT_DISTANCE)}:${Math.floor(y / MIN_SEAT_DISTANCE)}`;
  for (const [s, section] of layout.sections.entries()) {
    for (const [g, group] of section.groups.entries()) {
      for (const [i, seat] of group.seats.entries()) {
        const cx = Math.floor(seat.x / MIN_SEAT_DISTANCE);
        const cy = Math.floor(seat.y / MIN_SEAT_DISTANCE);
        let hit = false;
        for (let dx = -1; dx <= 1 && !hit; dx++) {
          for (let dy = -1; dy <= 1 && !hit; dy++) {
            hit = (cells.get(`${cx + dx}:${cy + dy}`) ?? []).some((o) => Math.hypot(o.x - seat.x, o.y - seat.y) < MIN_SEAT_DISTANCE);
          }
        }
        if (hit) issues.push({ code: "overlapping_seats", path: `sections.${s}.groups.${g}.seats.${i}` });
        const key = cell(seat.x, seat.y);
        const list = cells.get(key);
        if (list) list.push(seat);
        else cells.set(key, [seat]);
      }
    }
  }
  return issues;
}

/** What an issue points at: the row/table/zone/shape, and the seat if it is about one. */
export function issueTarget(layout: Layout, issue: LayoutIssue): { item?: string; seat?: string } {
  const [kind, a, , b, , c] = issue.path.split(".");
  if (kind === "shapes") return { item: layout.shapes[Number(a)]?.key };
  if (kind !== "sections" || b === undefined) return {};
  const group = layout.sections[Number(a)]?.groups[Number(b)];
  if (!group) return {};
  const seat = c === undefined ? undefined : group.seats[Number(c)];
  return { item: group.key, ...(seat ? { seat: seat.key } : {}) };
}

// Warnings (design doc 02 §2.8): sizes below the usual guidelines (EN 13200-1 and theatre
// practice). Unlike layoutIssues they never block using a plan: halls and fire services
// differ, so they are a hint to check, not a rule.

export const MIN_ROW_PITCH = 80;
export const MIN_SEAT_WIDTH = 45;
export const MAX_SEATS_WITHOUT_AISLE = 16;

export type LayoutWarning =
  | { code: "rows_too_close"; path: string; rows: [string, string]; distance: number }
  | { code: "narrow_seats"; path: string; row: string; width: number }
  | { code: "long_row"; path: string; row: string; seats: number };

export function layoutWarnings(layout: Layout): LayoutWarning[] {
  const out: LayoutWarning[] = [];
  const rows: { path: string; group: Group; y: number; x0: number; x1: number }[] = [];
  for (const [s, section] of layout.sections.entries()) {
    for (const [g, group] of section.groups.entries()) {
      if (group.kind !== "row" || group.seats.length === 0) continue;
      const path = `sections.${s}.groups.${g}`;
      const xs = group.seats.map((seat) => seat.x);
      rows.push({
        path,
        group,
        y: group.geometry?.y ?? median(group.seats.map((seat) => seat.y)),
        x0: Math.min(...xs),
        x1: Math.max(...xs),
      });
      const width = group.geometry?.seatWidth ?? median(neighbourGaps(group));
      if (width && width < MIN_SEAT_WIDTH) out.push({ code: "narrow_seats", path, row: group.label, width: Math.round(width) });
    }
  }
  // Rows one behind the other (they overlap side to side) closer than MIN_ROW_PITCH.
  rows.sort((a, b) => a.y - b.y);
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1];
    const b = rows[i];
    if (!a || !b) continue;
    const distance = Math.round(b.y - a.y);
    const sideBySide = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0;
    if (sideBySide && distance >= 20 && distance < MIN_ROW_PITCH)
      out.push({ code: "rows_too_close", path: b.path, rows: [a.group.label, b.group.label], distance });
  }
  // The longest run of neighbours in a row.
  const seats = listSeats(layout);
  const byKey = new Map(seats.map((s) => [s.key, s]));
  for (const r of rows) {
    let longest = 0;
    for (const seat of r.group.seats) {
      const info = byKey.get(seat.key);
      if (!info || info.leftKey) continue;
      let run = 1;
      for (let cur = info; cur.rightKey; run++) cur = byKey.get(cur.rightKey)!;
      longest = Math.max(longest, run);
    }
    if (longest > MAX_SEATS_WITHOUT_AISLE) out.push({ code: "long_row", path: r.path, row: r.group.label, seats: longest });
  }
  return out;
}

function neighbourGaps(group: Group): number[] {
  const gaps: number[] = [];
  group.seats.forEach((s, i) => {
    const next = group.seats[i + 1];
    if (next && !s.aisleAfter) gaps.push(Math.hypot(next.x - s.x, next.y - s.y));
  });
  return gaps;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}
