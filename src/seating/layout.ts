import { z } from "zod";
import { LOCALES } from "@/core/locale";

// The seating plan format (design doc 02 §2.8, design doc 03 §seating_plan): plain JSON, shared by the
// editor, the server and later the buyer's seat map. Version 2: every length is in
// centimetres. Version 1 (no unit, a seat 36 apart) is read and converted (upgradeLayout).
//
// A plan has sections; a section holds rows (seats left to right, an aisle after a seat
// breaks the row) and tables (a shape with seats around it). Shapes are drawn only (stage,
// labels). Zones are the price zones seats belong to.

export const LAYOUT_VERSION = 2;
export const MAX_SEATS = 5000;
/** 100 m. */
export const MAX_SIZE = 10_000;
/** Version 1 placed seats 36 apart; a seat is 52 cm wide. */
export const V1_TO_CM = 52 / 36;

export const NUMBERINGS = ["left-to-right", "right-to-left", "odd-left", "odd-right"] as const;
export type Numbering = (typeof NUMBERINGS)[number];
/** Usual sizes (design doc 02 §2.8): a seat 52 cm wide, rows 90 cm apart, an aisle 120 cm. */
export const DEFAULT_SEAT_WIDTH = 52;
export const DEFAULT_ROW_PITCH = 90;
export const DEFAULT_AISLE = 120;
/** A seat is drawn this large (cm); clicking within SEAT_HIT of its centre hits it. */
export const SEAT_RADIUS = 22;
export const SEAT_HIT = 26;

/** How seats are drawn: a plain dot, or a chair seen from above (seat and backrest). */
export const SEAT_STYLES = ["round", "chair"] as const;
export type SeatStyle = (typeof SEAT_STYLES)[number];

export const SEAT_TAGS = ["wheelchair", "companion", "restricted_view"] as const;
export type SeatTag = (typeof SEAT_TAGS)[number];

/** Stable ids: generated once, never derived again from a label. */
export const KEY = /^[A-Za-z0-9_-]{1,40}$/;
const key = z.string().regex(KEY);
const coord = z.number().finite().min(0).max(MAX_SIZE);
/** Rows and seats may reach past the walls while a plan is drawn; layoutIssues reports it (outside_plan). */
const looseCoord = z
  .number()
  .finite()
  .min(-5 * MAX_SIZE)
  .max(5 * MAX_SIZE);
const label = z.string().trim().min(1).max(20);
const text = z.object(
  Object.fromEntries(LOCALES.map((l) => [l, z.string().trim().max(100).optional()])) as Record<
    (typeof LOCALES)[number],
    z.ZodOptional<z.ZodString>
  >,
);

const SeatSchema = z.object({
  key,
  label,
  x: looseCoord,
  y: looseCoord,
  zone: key.optional(),
  tags: z.array(z.enum(SEAT_TAGS)).max(SEAT_TAGS.length).optional(),
  /** Rows only: an aisle (or other gap) to the right of this seat. */
  aisleAfter: z.boolean().optional(),
  /** Rows with a geometry: the seat's place in it (0 = leftmost), so it keeps its key. */
  slot: z.number().int().min(0).max(199).optional(),
});

/**
 * How a row was laid out, so it can be laid out again when something changes (seat width,
 * curve, the stage): the seats are then derived from this, keeping their keys by slot.
 * Rows without it (imported, or moved seat by seat) keep their seats as they are.
 */
const RowGeometrySchema = z.object({
  /** The middle of the row. */
  x: looseCoord,
  y: looseCoord,
  count: z.number().int().min(1).max(200),
  seatWidth: z.number().finite().min(20).max(200),
  /** straight, or parallel to the front of the stage. */
  curve: z.enum(["straight", "stage"]),
  /** A gap after this many seats from the left. */
  aisle: z.object({ after: z.number().int().min(1).max(199), width: z.number().finite().min(10).max(1000) }).optional(),
  numbering: z.enum(NUMBERINGS),
  firstNumber: z.number().int().min(0).max(9999),
  /** Slots without a seat (a pillar): the numbering skips them too. */
  skip: z.array(z.number().int().min(0).max(199)).max(200).optional(),
});

const RowSchema = z.object({
  kind: z.literal("row"),
  key,
  label,
  geometry: RowGeometrySchema.optional(),
  seats: z.array(SeatSchema).max(MAX_SEATS),
});

const BoxSchema = z.object({
  x: coord,
  y: coord,
  width: z.number().finite().positive().max(MAX_SIZE),
  height: z.number().finite().positive().max(MAX_SIZE),
  /** Degrees, clockwise around the center. */
  rotation: z.number().finite().min(-360).max(360).optional(),
});

const TableSchema = z.object({
  kind: z.literal("table"),
  key,
  label,
  shape: BoxSchema.extend({ type: z.enum(["rect", "round"]) }),
  seats: z.array(SeatSchema).max(MAX_SEATS),
});

const SectionSchema = z.object({
  key,
  label: text,
  groups: z.array(z.discriminatedUnion("kind", [RowSchema, TableSchema])).max(MAX_SEATS),
});

const ShapeSchema = BoxSchema.extend({
  key,
  type: z.enum(["rect", "ellipse"]),
  /** stage: drawn and announced as the stage; other: decoration (pillar, bar, ...). */
  role: z.enum(["stage", "other"]),
  label: text.optional(),
});

const ZoneSchema = z.object({ key, name: text, color: z.string().regex(/^#[0-9a-f]{6}$/i) });

/**
 * The stage, at most one: drawn, announced, and what rows can curve around. `y` is its back
 * edge (against the wall); it reaches `depth` towards the audience, which sits below it
 * (facing "down") or above it ("up"). arc = half an ellipse, rounded = a rectangle with
 * rounded front corners (`radius`), rect = a rectangle.
 */
const StageSchema = z.object({
  shape: z.enum(["arc", "rounded", "rect"]),
  x: coord,
  y: coord,
  width: z.number().finite().min(50).max(MAX_SIZE),
  depth: z.number().finite().min(20).max(MAX_SIZE),
  radius: z.number().finite().min(0).max(MAX_SIZE).optional(),
  facing: z.enum(["down", "up"]),
  label: text.optional(),
});

const DefaultsSchema = z.object({
  seatWidth: z.number().finite().min(20).max(200),
  rowPitch: z.number().finite().min(30).max(500),
});

const base = {
  width: z.number().finite().positive().max(MAX_SIZE),
  height: z.number().finite().positive().max(MAX_SIZE),
  zones: z.array(ZoneSchema).max(50),
  sections: z.array(SectionSchema).max(100),
  shapes: z.array(ShapeSchema).max(500),
};

export const LayoutSchema = z.object({
  version: z.literal(LAYOUT_VERSION),
  ...base,
  stage: StageSchema.optional(),
  /** Sizes for new rows. */
  defaults: DefaultsSchema.optional(),
  /** How seats are drawn; "round" when absent (plans from before this existed). */
  seatStyle: z.enum(SEAT_STYLES).optional(),
});

/** Any version this code can read; `upgradeLayout` turns it into the current one. */
export const AnyLayoutSchema = z.union([LayoutSchema, z.object({ version: z.literal(1), ...base })]);

export type Layout = z.infer<typeof LayoutSchema>;
/** A plan as stored, in any version this code reads. */
export type StoredLayout = z.infer<typeof AnyLayoutSchema>;
export type Stage = NonNullable<Layout["stage"]>;
export type RowGeometry = NonNullable<Row["geometry"]>;
export type Section = Layout["sections"][number];
export type Group = Section["groups"][number];
export type Row = Extract<Group, { kind: "row" }>;
export type Table = Extract<Group, { kind: "table" }>;
export type Seat = Row["seats"][number];
export type Shape = Layout["shapes"][number];
export type Zone = Layout["zones"][number];

/** A plan with nothing in it yet: 20 × 15 m. */
export function emptyLayout(width = 2000, height = 1500): Layout {
  return {
    version: LAYOUT_VERSION,
    width,
    height,
    zones: [],
    sections: [],
    shapes: [],
    defaults: { seatWidth: DEFAULT_SEAT_WIDTH, rowPitch: DEFAULT_ROW_PITCH },
  };
}

/**
 * A stored plan of any version as the current one. Version 1: every length times
 * V1_TO_CM, and its stage shape becomes the stage (facing the side where the seats are).
 */
export function upgradeLayout(input: z.infer<typeof AnyLayoutSchema>): Layout {
  if (input.version === LAYOUT_VERSION) return input;
  const k = (v: number) => Math.round(v * V1_TO_CM * 10) / 10;
  const box = <T extends { x: number; y: number; width: number; height: number }>(b: T): T => ({
    ...b,
    x: k(b.x),
    y: k(b.y),
    width: k(b.width),
    height: k(b.height),
  });
  const sections = input.sections.map((s) => ({
    ...s,
    groups: s.groups.map((g) => {
      const seats = g.seats.map((seat) => ({ ...seat, x: k(seat.x), y: k(seat.y) }));
      return g.kind === "row" ? { ...g, seats } : { ...g, shape: box(g.shape), seats };
    }),
  }));
  const shapes = input.shapes.map(box);
  const stageShape = shapes.find((s) => s.role === "stage");
  let stage: Stage | undefined;
  if (stageShape) {
    const seatYs = sections.flatMap((s) => s.groups.flatMap((g) => g.seats.map((seat) => seat.y)));
    const middle = stageShape.y + stageShape.height / 2;
    const below = seatYs.filter((y) => y > middle).length >= seatYs.length / 2;
    stage = {
      shape: "rect",
      x: stageShape.x + stageShape.width / 2,
      y: below ? stageShape.y : stageShape.y + stageShape.height,
      width: stageShape.width,
      depth: stageShape.height,
      facing: below ? "down" : "up",
      ...(stageShape.label ? { label: stageShape.label } : {}),
    };
  }
  return {
    version: LAYOUT_VERSION,
    width: k(input.width),
    height: k(input.height),
    zones: input.zones,
    sections,
    shapes: shapes.filter((s) => s !== stageShape),
    ...(stage ? { stage } : {}),
    defaults: { seatWidth: DEFAULT_SEAT_WIDTH, rowPitch: DEFAULT_ROW_PITCH },
  };
}

/** Reads a stored plan (any version) as the current one; throws when it is not a plan. */
export function readLayout(json: unknown): Layout {
  return upgradeLayout(AnyLayoutSchema.parse(json));
}

// The seats of a plan as one flat list, with their neighbours: what the server stores when
// a plan is frozen (seat rows) and what "no single seats" (design doc 05 §4) needs.

export type SeatInfo = {
  key: string;
  /** What is printed: row "F" + seat "12", or table "J" + seat "J5". */
  sectionKey: string;
  groupKind: "row" | "table";
  groupLabel: string;
  label: string;
  zone: string | null;
  tags: SeatTag[];
  x: number;
  y: number;
  /** Neighbours in the same row; null at the end of a row or next to an aisle. Never at tables. */
  leftKey: string | null;
  rightKey: string | null;
  /** Order for lists: section, group, then seat. */
  sortOrder: number;
};

export function listSeats(layout: Layout): SeatInfo[] {
  const out: SeatInfo[] = [];
  for (const section of layout.sections) {
    for (const group of section.groups) {
      group.seats.forEach((seat, i) => {
        const left = group.seats[i - 1];
        const right = group.seats[i + 1];
        const inRow = group.kind === "row";
        out.push({
          key: seat.key,
          sectionKey: section.key,
          groupKind: group.kind,
          groupLabel: group.label,
          label: seat.label,
          zone: seat.zone ?? null,
          tags: seat.tags ?? [],
          x: seat.x,
          y: seat.y,
          leftKey: inRow && left && !left.aisleAfter ? left.key : null,
          rightKey: inRow && right && !seat.aisleAfter ? right.key : null,
          sortOrder: out.length,
        });
      });
    }
  }
  return out;
}

/** Also of a plan as stored (any version): counting needs no conversion. */
export function countSeats(layout: Pick<StoredLayout, "sections">): number {
  return layout.sections.reduce((n, s) => n + s.groups.reduce((m, g) => m + g.seats.length, 0), 0);
}

/** Seats per zone key ("" = no zone), e.g. to check every zone has a price. */
export function seatsPerZone(layout: Layout): Map<string, number> {
  const counts = new Map<string, number>();
  for (const seat of listSeats(layout)) counts.set(seat.zone ?? "", (counts.get(seat.zone ?? "") ?? 0) + 1);
  return counts;
}

/** Every seat of the plan, section by section, group by group. */
export const allSeats = (layout: Pick<StoredLayout, "sections">): Seat[] =>
  layout.sections.flatMap((s) => s.groups.flatMap((g) => g.seats));

/** A point on the plan, in centimetres. */
export type Point = { x: number; y: number };

/** A rectangle on the plan, in centimetres. */
export type Box = Point & { width: number; height: number };

/**
 * A new, empty plan: 20 × 15 m with a stage already in it (an arc of 8 × 3 m against the top
 * wall, the audience below), since nearly every hall has one. It can be changed or deleted.
 */
export function newPlanLayout(): Layout {
  return {
    ...emptyLayout(),
    stage: { x: 1000, y: 0, shape: "arc", width: 800, depth: 300, facing: "down", label: { nl: "Podium", en: "Stage" } },
  };
}
