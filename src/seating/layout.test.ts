import { describe, expect, it } from "vitest";
import { onStage, rowPositions, seatNumbers, stagePath } from "./geometry";
import {
  countSeats,
  emptyLayout,
  type Layout,
  LayoutSchema,
  listSeats,
  newPlanLayout,
  readLayout,
  type Row,
  type Seat,
  seatsPerZone,
  V1_TO_CM,
} from "./layout";
import { layoutIssues, layoutWarnings } from "./rules";
import {
  addRow,
  addRowBlock,
  deleteItems,
  deleteSeats,
  emptySlots,
  moveItems,
  renumberRow,
  restoreSlots,
  setStage,
  STAGE_KEY,
  updateRowGeometry,
  updateStage,
} from "./edit";

describe("layout and seats", () => {
  const seat = (key: string, x: number, extra: Partial<Seat> = {}): Seat => ({
    key,
    label: key.replace(/\D/g, ""),
    x,
    y: 100,
    zone: "a",
    ...extra,
  });

  /** Row F: 1 2 | aisle | 3 4, and a table T with two seats. */
  function sample(): Layout {
    return {
      ...emptyLayout(),
      zones: [{ key: "a", name: { nl: "Zone A" }, color: "#3b82f6" }],
      sections: [
        {
          key: "parterre",
          label: { nl: "Parterre" },
          groups: [
            {
              kind: "row",
              key: "row-f",
              label: "F",
              seats: [seat("f1", 100), seat("f2", 140, { aisleAfter: true }), seat("f3", 220), seat("f4", 260)],
            },
            {
              kind: "table",
              key: "table-t",
              label: "T",
              shape: { type: "round", x: 400, y: 80, width: 60, height: 60 },
              seats: [seat("t1", 390, { label: "T1" }), seat("t2", 470, { label: "T2" })],
            },
          ],
        },
      ],
    };
  }

  describe("layout", () => {
    it("accepts a well-formed plan without issues", () => {
      expect(LayoutSchema.safeParse(sample()).success).toBe(true);
      expect(layoutIssues(sample())).toEqual([]);
    });

    it("refuses what is not a plan, and drops unknown properties", () => {
      const plan = sample();
      for (const broken of [
        { ...plan, version: 3 },
        { ...plan, width: -1 },
        { ...plan, zones: [{ key: "a", name: {}, color: "blue" }] },
        { ...plan, sections: [{ ...plan.sections[0], groups: [{ kind: "booth", key: "x", label: "X", seats: [] }] }] },
        { ...plan, sections: [{ ...plan.sections[0], key: "../x" }] },
      ]) {
        expect(LayoutSchema.safeParse(broken).success).toBe(false);
      }
      const extra = { ...plan, shapes: [{ key: "s", type: "rect", role: "stage", x: 0, y: 0, width: 10, height: 10, onclick: "x" }] };
      expect(JSON.stringify(LayoutSchema.parse(extra))).not.toContain("onclick");
    });

    it("finds what a draft may have but a plan in use may not", () => {
      const plan = sample();
      const row = plan.sections[0]!.groups[0]!;
      row.seats[1]!.key = "f1";
      row.seats[2]!.label = "1";
      row.seats[3]!.zone = "nope";
      row.seats[3]!.x = 5000;
      plan.sections[0]!.groups[1]!.label = "F";
      expect(layoutIssues(plan).map((i) => [i.code, i.path])).toEqual([
        ["duplicate_key", "sections.0.groups.0.seats.1"],
        ["duplicate_seat_label", "sections.0.groups.0.seats.2"],
        ["unknown_zone", "sections.0.groups.0.seats.3"],
        ["outside_plan", "sections.0.groups.0.seats.3"],
      ]);
      // A row F and a table F may coexist; two rows F may not.
      plan.sections[0]!.groups.push({ ...structuredClone(row), key: "row-f2", seats: [] });
      expect(layoutIssues(plan).map((i) => i.code)).toContain("duplicate_group_label");
      expect(layoutIssues(emptyLayout()).map((i) => i.code)).toEqual(["no_seats"]);
    });

    it("checks a plan of the largest size the API takes quickly, even with every seat in one spot", () => {
      // About 2 MB of JSON (the body limit): far over MAX_SEATS, all on top of each other.
      const stacked = {
        ...sample(),
        sections: [{ key: "s", label: {}, groups: [{ kind: "row" as const, key: "r", label: "A", seats: [] as Seat[] }] }],
      };
      for (let i = 0; i < 40_000; i++) stacked.sections[0]!.groups[0]!.seats.push(seat(`s${i}`, 100));
      const started = performance.now();
      expect(layoutIssues(stacked).map((i) => i.code)).toContain("too_many_seats");
      expect(performance.now() - started).toBeLessThan(1000);
    });
  });

  describe("seats", () => {
    it("knows each seat's neighbours, broken by aisles, none at tables", () => {
      const seats = listSeats(sample());
      expect(seats.map((s) => [s.key, s.leftKey, s.rightKey])).toEqual([
        ["f1", null, "f2"],
        ["f2", "f1", null],
        ["f3", null, "f4"],
        ["f4", "f3", null],
        ["t1", null, null],
        ["t2", null, null],
      ]);
      expect(seats[4]).toMatchObject({ groupKind: "table", groupLabel: "T", label: "T1", sortOrder: 4 });
    });

    it("counts seats, also per zone", () => {
      const plan = sample();
      plan.sections[0]!.groups[1]!.seats[0]!.zone = undefined;
      expect(countSeats(plan)).toBe(6);
      expect(Object.fromEntries(seatsPerZone(plan))).toEqual({ a: 5, "": 1 });
    });
  });

  describe("geometry", () => {
    it("numbers seats the usual ways", () => {
      expect(seatNumbers(5, "left-to-right")).toEqual(["1", "2", "3", "4", "5"]);
      expect(seatNumbers(5, "right-to-left")).toEqual(["5", "4", "3", "2", "1"]);
      expect(seatNumbers(7, "odd-left")).toEqual(["7", "5", "3", "1", "2", "4", "6"]);
      expect(seatNumbers(6, "odd-right")).toEqual(["6", "4", "2", "1", "3", "5"]);
      expect(seatNumbers(3, "left-to-right", 11)).toEqual(["11", "12", "13"]);
      expect(seatNumbers(0, "odd-left")).toEqual([]);
    });

    it("places a straight or curved row", () => {
      expect(rowPositions(3, { x: 100, y: 50 }, 40)).toEqual([
        { x: 100, y: 50 },
        { x: 140, y: 50 },
        { x: 180, y: 50 },
      ]);
      const curved = rowPositions(5, { x: 0, y: 0 }, 10, 20);
      expect(curved.map((p) => p.y)).toEqual([0, 15, 20, 15, 0]);
      expect(rowPositions(1, { x: 5, y: 5 }, 10, 20)).toEqual([{ x: 5, y: 25 }]);
    });
  });
});

describe("sizes, stage and warnings", () => {
  // Step 10e: plans in centimetres, rows laid out from a geometry, the stage, warnings.

  const base = (): Layout => ({ ...emptyLayout(2000, 1500), zones: [{ key: "a", name: { nl: "A" }, color: "#3b82f6" }] });
  const rowOf = (layout: Layout, i = 0) => layout.sections[0]!.groups[i] as Row;

  describe("version 1 plans", () => {
    const v1 = {
      version: 1,
      width: 360,
      height: 360,
      zones: [],
      sections: [
        {
          key: "zaal",
          label: { nl: "Zaal" },
          groups: [{ kind: "row", key: "r", label: "A", seats: [{ key: "s1", label: "1", x: 36, y: 72 }] }],
        },
      ],
      shapes: [{ key: "stage", type: "rect", role: "stage", x: 0, y: 288, width: 360, height: 72 }],
    };

    it("are read in centimetres, with their stage as the stage", () => {
      const layout = readLayout(v1);
      expect(LayoutSchema.parse(layout)).toEqual(layout);
      expect(layout).toMatchObject({ version: 2, width: 520, height: 520, shapes: [] });
      expect(rowOf(layout).seats[0]).toMatchObject({ key: "s1", x: 52, y: 104 });
      // Seats above the stage: it faces up, its back edge is its bottom.
      expect(layout.stage).toMatchObject({ shape: "rect", x: 260, y: 520, width: 520, depth: 104, facing: "up" });
      expect(Math.round(72 * V1_TO_CM)).toBe(104);
    });

    it("are refused when they are not a plan", () => {
      expect(() => readLayout({ ...v1, version: 3 })).toThrow();
    });
  });

  describe("rows from a geometry", () => {
    it("keep seat keys, zones and tags when laid out again", () => {
      const { layout, key } = addRow(base(), { label: "A", count: 4, numbering: "left-to-right", center: { x: 1000, y: 500 } });
      const keys = rowOf(layout).seats.map((s) => s.key);
      const wider = updateRowGeometry(layout, key, { seatWidth: 60 });
      expect(rowOf(wider).seats.map((s) => s.key)).toEqual(keys);
      expect(rowOf(wider).seats.map((s) => s.x)).toEqual([910, 970, 1030, 1090]);
      // More seats: the old ones keep their keys, the new ones get new keys and the row's zone.
      const longer = updateRowGeometry(layout, key, { count: 6 });
      expect(
        rowOf(longer)
          .seats.slice(0, 4)
          .map((s) => s.key),
      ).toEqual(keys);
      expect(rowOf(longer).seats.every((s) => s.zone === "a")).toBe(true);
      // Fewer: the seats at the end go.
      expect(rowOf(updateRowGeometry(layout, key, { count: 2 })).seats.map((s) => s.key)).toEqual(keys.slice(0, 2));
    });

    it("renumber through the geometry", () => {
      const { layout, key } = addRow(base(), { label: "A", count: 4, numbering: "left-to-right", center: { x: 1000, y: 500 } });
      const next = renumberRow(layout, key, "right-to-left", 11);
      expect(rowOf(next).seats.map((s) => s.label)).toEqual(["14", "13", "12", "11"]);
      expect(rowOf(next).geometry).toMatchObject({ numbering: "right-to-left", firstNumber: 11 });
    });

    it("keep a removed seat's slot empty, so numbering and neighbours stay right", () => {
      const { layout, key } = addRow(base(), { label: "A", count: 4, numbering: "left-to-right", center: { x: 1000, y: 500 } });
      const [, second] = rowOf(layout).seats;
      const gone = deleteSeats(layout, new Set([second!.key]));
      expect(rowOf(gone).geometry?.skip).toEqual([1]);
      // Laid out again (wider seats), the slot stays empty.
      const again = updateRowGeometry(gone, key, { seatWidth: 56 });
      expect(rowOf(again).seats.map((s) => s.label)).toEqual(["1", "3", "4"]);
      expect(listSeats(again).find((s) => s.label === "1")?.rightKey).toBeNull();
    });

    it("come as a block, one row pitch apart, behind the stage", () => {
      const withStage = setStage(base(), { shape: "rect", width: 800, depth: 300, facing: "down" });
      const { layout, keys } = addRowBlock(withStage, { rows: 3, count: 10, curve: "straight", middleAisle: true, numbering: "odd-left" });
      expect(keys).toHaveLength(3);
      const rows = layout.sections[0]!.groups;
      expect(rows.map((r) => r.label)).toEqual(["A", "B", "C"]);
      // First row 1.60 m in front of the stage, then every 90 cm.
      expect(rows.map((r) => r.seats[0]!.y)).toEqual([460, 550, 640]);
      expect(layoutIssues(layout)).toEqual([]);
      // The next block goes behind the last row.
      const more = addRowBlock(layout, { rows: 1, count: 4, curve: "straight", middleAisle: false, numbering: "left-to-right" });
      expect(rowOf(more.layout, 3)).toMatchObject({ label: "D" });
      expect(rowOf(more.layout, 3).seats[0]!.y).toBe(730);
      // Rows past the bottom edge make the plan larger.
      const deep = addRowBlock(layout, { rows: 12, count: 4, curve: "straight", middleAisle: false, numbering: "left-to-right" }).layout;
      expect(deep.height).toBeGreaterThan(1500);
      expect(layoutIssues(deep).map((i) => i.code)).not.toContain("outside_plan");
    });
  });

  describe("the stage", () => {
    it("is there in a new plan, centred against the top wall", () => {
      const layout = newPlanLayout();
      expect(layout.stage).toMatchObject({ shape: "arc", x: 1000, y: 0, width: 800, depth: 300, facing: "down" });
      expect(LayoutSchema.parse(layout)).toEqual(layout);
      // A block goes 1.60 m in front of it; around the arc, the seats beside the aisle sit a little higher.
      const { layout: withRows } = addRowBlock(layout, { rows: 1, count: 10, curve: "stage", middleAisle: true, numbering: "odd-left" });
      expect(rowOf(withRows).geometry?.y).toBe(460);
      expect(Math.max(...rowOf(withRows).seats.map((s) => s.y))).toBeGreaterThan(440);
      expect(layoutIssues(withRows)).toEqual([]);
    });

    const withStage = (shape: "arc" | "rect" | "rounded" = "arc") => setStage(base(), { shape, width: 800, depth: 300, facing: "down" });

    it("is drawn and knows what lies on it", () => {
      const layout = withStage();
      expect(layout.stage).toMatchObject({ x: 1000, y: 0 });
      expect(stagePath(layout.stage!)).toBe("M600 0A400 300 0 0 0 1400 0Z");
      expect(stagePath({ ...layout.stage!, shape: "rounded", radius: 100 })).toBe("M600 0H1400V200Q1400 300 1300 300H700Q600 300 600 200Z");
      expect(onStage(layout.stage!, 1000, 250)).toBe(true);
      // The arc is narrower near its front than a rectangle would be.
      expect(onStage(layout.stage!, 1350, 250)).toBe(false);
      expect(onStage({ ...layout.stage!, shape: "rect" }, 1350, 250)).toBe(true);
      const { layout: seated } = addRow(layout, { label: "A", count: 2, numbering: "left-to-right", center: { x: 1000, y: 200 } });
      expect(layoutIssues(seated).map((i) => i.code)).toContain("on_stage");
    });

    it("bends rows around it, keeping a seat width between seats", () => {
      const { layout, key } = addRow(withStage(), {
        label: "A",
        count: 9,
        numbering: "left-to-right",
        center: { x: 1000, y: 460 },
        curve: "stage",
      });
      const seats = rowOf(layout).seats;
      // The middle seat sits at the row's place; the ends curve back towards the stage.
      expect(seats[4]).toMatchObject({ x: 1000, y: 460 });
      expect(seats[0]!.y).toBeLessThan(460);
      expect(seats[0]!.y).toBe(seats[8]!.y);
      for (let i = 1; i < seats.length; i++)
        expect(Math.hypot(seats[i]!.x - seats[i - 1]!.x, seats[i]!.y - seats[i - 1]!.y)).toBeCloseTo(52, 0);
      // A deeper stage: the rows around it follow.
      const deeper = updateStage(layout, { depth: 360 });
      expect(rowOf(deeper).seats.map((s) => s.key)).toEqual(seats.map((s) => s.key));
      expect(rowOf(deeper).seats[0]!.y).not.toBe(seats[0]!.y);
      expect(rowOf(deeper).geometry?.curve).toBe("stage");
      expect(updateRowGeometry(layout, key, { curve: "straight" }).sections[0]!.groups[0]!.seats.every((s) => s.y === 460)).toBe(true);
    });

    it("is an item: moved (rows follow) and deleted", () => {
      const { layout } = addRow(withStage(), {
        label: "A",
        count: 13,
        numbering: "left-to-right",
        center: { x: 1000, y: 460 },
        curve: "stage",
      });
      const moved = moveItems(layout, new Set([STAGE_KEY]), 0, 60);
      expect(moved.stage?.y).toBe(60);
      // Closer to the row now: its ends bend in more.
      expect(rowOf(moved).seats[0]!.y).not.toBe(rowOf(layout).seats[0]!.y);
      expect(deleteItems(layout, new Set([STAGE_KEY])).stage).toBeUndefined();
    });
  });

  describe("warnings", () => {
    it("flag rows too close, narrow seats and long rows, but are no issues", () => {
      let layout = addRow(base(), { label: "A", count: 18, numbering: "left-to-right", center: { x: 1000, y: 400 } }).layout;
      layout = addRow(layout, { label: "B", count: 4, numbering: "left-to-right", center: { x: 1000, y: 470 }, seatWidth: 42 }).layout;
      const codes = layoutWarnings(layout).map((w) => w.code);
      expect(codes.sort()).toEqual(["long_row", "narrow_seats", "rows_too_close"]);
      expect(layoutWarnings(layout).find((w) => w.code === "rows_too_close")).toMatchObject({ rows: ["A", "B"], distance: 70 });
      expect(layoutIssues(layout)).toEqual([]);
      // An aisle in the middle ends the long run.
      const ok = addRow(base(), { label: "A", count: 18, numbering: "left-to-right", center: { x: 1000, y: 400 }, aisleAfter: 9 }).layout;
      expect(layoutWarnings(ok)).toEqual([]);
    });
  });

  describe("empty slots", () => {
    it("are shown where the seat was and can be filled again", () => {
      const { layout, key } = addRow(base(), { label: "A", count: 3, numbering: "left-to-right", center: { x: 1000, y: 500 } });
      const middle = rowOf(layout).seats[1];
      const gone = deleteSeats(layout, new Set([middle!.key]));
      expect(emptySlots(gone)).toEqual([{ rowKey: key, slot: 1, x: middle!.x, y: middle!.y }]);
      const back = restoreSlots(gone, key, [1]);
      expect(rowOf(back).seats.map((s) => s.label)).toEqual(["1", "2", "3"]);
      expect(rowOf(back).geometry?.skip).toBeUndefined();
      expect(emptySlots(back)).toEqual([]);
    });
  });
});
