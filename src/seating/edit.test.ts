import { describe, expect, it } from "vitest";
import { addRow, addRowBlock, addShape, addTable, duplicateItems, ensureSection, nextRowLabel, rectangularHall } from "./edit";
import {
  deleteItems,
  itemAt,
  itemBounds,
  moveItems,
  newKey,
  contentBounds,
  deleteSeats,
  groupsOfSeats,
  itemsInBox,
  moveSeats,
  seatAt,
  seatKeysOf,
  seatsInBox,
} from "./items";
import {
  addZone,
  curveRow,
  deleteZone,
  fitPlan,
  relabelGroup,
  renumberRow,
  renumberTable,
  resizePlan,
  rowCurve,
  rowNumbering,
  setSeatTag,
  setSeatZone,
  updateRowGeometry,
  updateShape,
  updateZone,
  setSeatStyle,
} from "./modify";
import { countSeats, emptyLayout, KEY, type Layout, LayoutSchema, listSeats, newPlanLayout, type Row } from "./layout";
import { issueTarget, layoutIssues } from "./rules";

describe("editing", () => {
  const base = (): Layout => ({ ...emptyLayout(1000, 800), zones: [{ key: "a", name: { nl: "A" }, color: "#3b82f6" }] });

  describe("keys", () => {
    it("are random and valid", () => {
      const a = newKey("s");
      expect(a).toMatch(KEY);
      expect(a).not.toBe(newKey("s"));
    });
  });

  describe("rows", () => {
    it("add a row with numbering, the first zone and an aisle", () => {
      const { layout, key } = addRow(base(), { label: "A", count: 6, numbering: "odd-left", center: { x: 400, y: 100 }, aisleAfter: 3 });
      const row = layout.sections[0]!.groups[0];
      expect(row).toMatchObject({ kind: "row", key, label: "A" });
      expect(row!.seats.map((s) => s.label)).toEqual(["5", "3", "1", "2", "4", "6"]);
      // 52 cm seats, a 120 cm aisle, centred on x = 400.
      expect(row!.seats.map((s) => s.x)).toEqual([210, 262, 314, 486, 538, 590]);
      expect(row!.seats.every((s) => s.zone === "a")).toBe(true);
      expect(listSeats(layout).map((s) => s.rightKey === null)).toEqual([false, false, true, false, false, true]);
      expect(layoutIssues(layout)).toEqual([]);
    });

    it("continue the row letters", () => {
      let layout = base();
      expect(nextRowLabel(layout)).toBe("A");
      for (const label of ["A", "B", "Z"])
        layout = addRow(layout, { label, count: 1, numbering: "left-to-right", center: { x: 50, y: 50 } }).layout;
      expect(nextRowLabel(layout)).toBe("AA");
    });
  });

  describe("tables", () => {
    it("put seats around a round table, labelled like J1, J2", () => {
      const { layout } = addTable(base(), { label: "J", type: "round", seats: 4, center: { x: 300, y: 300 } });
      const table = layout.sections[0]!.groups[0];
      expect(table!.kind).toBe("table");
      expect(table!.seats.map((s) => [s.label, s.x, s.y])).toEqual([
        ["J1", 300, 220],
        ["J2", 380, 300],
        ["J3", 300, 380],
        ["J4", 220, 300],
      ]);
      // No neighbours at tables.
      expect(listSeats(layout).every((s) => !s.leftKey && !s.rightKey)).toBe(true);
    });

    it("put seats along the long sides of a rectangular table", () => {
      const { layout } = addTable(base(), { label: "T", type: "rect", seats: 5, center: { x: 300, y: 300 } });
      const ys = layout.sections[0]!.groups[0]!.seats.map((s) => s.y);
      expect(ys.filter((y) => y < 300)).toHaveLength(3);
      expect(ys.filter((y) => y > 300)).toHaveLength(2);
    });
  });

  describe("moving and deleting", () => {
    it("moves rows, tables and shapes together, and stays inside the plan", () => {
      let layout = addRow(base(), { label: "A", count: 2, numbering: "left-to-right", center: { x: 126, y: 100 } }).layout;
      const row = layout.sections[0]!.groups[0]!.key;
      const added = addTable(layout, { label: "T", type: "round", seats: 2, center: { x: 500, y: 500 } });
      layout = added.layout;
      const stage = addShape(layout, { type: "rect", role: "stage", x: 100, y: 700, width: 800, height: 60 });
      layout = stage.layout;

      const moved = moveItems(layout, new Set([row, added.key]), 20, -10);
      expect(moved.sections[0]!.groups[0]!.seats[0]).toMatchObject({ x: 120, y: 90 });
      expect(moved.sections[0]!.groups[1]!.kind === "table" && moved.sections[0]!.groups[1]!.shape.x).toBe(480);
      expect(moved.shapes[0]!.x).toBe(100);

      // Asked to go 500 left: only as far as the edge.
      const edge = moveItems(layout, new Set([row]), -500, 0);
      expect(itemBounds(edge, row)?.x).toBe(0);
      expect(moveItems(layout, new Set([stage.key]), 0, 500).shapes[0]!.y).toBe(740);
    });

    it("deletes the chosen items only", () => {
      let layout = addRow(base(), { label: "A", count: 3, numbering: "left-to-right", center: { x: 152, y: 100 } }).layout;
      const { layout: withB, key } = addRow(layout, { label: "B", count: 3, numbering: "left-to-right", center: { x: 152, y: 200 } });
      layout = deleteItems(withB, new Set([key]));
      expect(layout.sections[0]!.groups.map((g) => g.label)).toEqual(["A"]);
    });

    it("finds the item under a point", () => {
      const { layout, key } = addRow(base(), { label: "A", count: 3, numbering: "left-to-right", center: { x: 152, y: 100 } });
      expect(itemAt(layout, { x: 152, y: 105 })).toBe(key);
      expect(itemAt(layout, { x: 600, y: 600 })).toBeNull();
    });
  });

  describe("rectangularHall", () => {
    it("makes rows A… nearest to the stage, ready to use", () => {
      const layout = rectangularHall({ rows: 10, seatsPerRow: 20, middleAisle: true, stage: "bottom", numbering: "odd-left" });
      expect(LayoutSchema.parse(layout)).toEqual(layout);
      expect(layoutIssues(layout)).toEqual([]);
      expect(countSeats(layout)).toBe(200);
      const rows = layout.sections[0]!.groups;
      expect(rows.map((r) => r.label).slice(0, 3)).toEqual(["A", "B", "C"]);
      const stage = layout.stage!;
      // Stage at the bottom: row A lowest of the rows, just above the stage.
      expect(stage.facing).toBe("up");
      expect(rows[0]!.seats[0]!.y).toBeGreaterThan(rows[1]!.seats[0]!.y);
      expect(rows[0]!.seats[0]!.y).toBeLessThan(stage.y - stage.depth);
      expect(rows[0]!.seats[0]!.y - rows[1]!.seats[0]!.y).toBe(90);
      expect(rows[0]!.seats.filter((s) => s.aisleAfter)).toHaveLength(1);
    });

    it("keeps an existing section when adding", () => {
      const { section } = ensureSection(
        rectangularHall({ rows: 1, seatsPerRow: 2, middleAisle: false, stage: "top", numbering: "left-to-right" }),
      );
      expect(section.groups).toHaveLength(1);
    });
  });
});

describe("changes", () => {
  const base = (): Layout => ({ ...emptyLayout(1000, 800), zones: [{ key: "a", name: { nl: "A" }, color: "#3b82f6" }] });
  const withRow = (count = 5, numbering: "left-to-right" | "odd-left" = "left-to-right") =>
    addRow(base(), { label: "A", count, numbering, center: { x: 500, y: 200 } });
  const row = (layout: Layout, i = 0) => layout.sections[0]!.groups[i] as Row;

  describe("curving rows", () => {
    it("bends a row along an arc and reads the curve back", () => {
      const { layout, key } = withRow(5);
      const curved = curveRow(layout, key, 40);
      expect(row(curved).seats.map((s) => s.y)).toEqual([200, 230, 240, 230, 200]);
      expect(row(curved).seats.map((s) => s.x)).toEqual(row(layout).seats.map((s) => s.x));
      expect(rowCurve(row(curved))).toBe(40);
      // Back to straight, and keys stay.
      const straight = curveRow(curved, key, 0);
      expect(row(straight).seats).toEqual(row(layout).seats);
    });

    it("stays inside the plan", () => {
      const { layout, key } = withRow(5);
      expect(Math.min(...row(curveRow(layout, key, -500)).seats.map((s) => s.y))).toBe(0);
    });
  });

  describe("numbering and labels", () => {
    it("renumbers a row left to right as drawn, keeping seat keys", () => {
      const { layout, key } = withRow(5);
      expect(rowNumbering(row(layout))).toEqual({ numbering: "left-to-right", first: 1 });
      const next = renumberRow(layout, key, "odd-left", 1);
      expect(row(next).seats.map((s) => s.label)).toEqual(["5", "3", "1", "2", "4"]);
      expect(row(next).seats.map((s) => s.key)).toEqual(row(layout).seats.map((s) => s.key));
      expect(rowNumbering(row(next))).toEqual({ numbering: "odd-left", first: 1 });
      expect(rowNumbering(row(renumberRow(layout, key, "right-to-left", 101)))).toEqual({ numbering: "right-to-left", first: 101 });
    });

    it("relabels a table and the seats named after it", () => {
      const { layout, key } = addTable(base(), { label: "J", type: "round", seats: 3, center: { x: 300, y: 300 } });
      const custom = {
        ...layout,
        sections: [
          {
            ...layout.sections[0]!,
            groups: [
              {
                ...layout.sections[0]!.groups[0]!,
                seats: layout.sections[0]!.groups[0]!.seats.map((s, i) => (i === 2 ? { ...s, label: "Bar" } : s)),
              },
            ],
          },
        ],
      };
      const next = relabelGroup(custom, key, "K");
      expect(next.sections[0]!.groups[0]!.label).toBe("K");
      expect(next.sections[0]!.groups[0]!.seats.map((s) => s.label)).toEqual(["K1", "K2", "Bar"]);
      expect(renumberTable(next, key, 5).sections[0]!.groups[0]!.seats.map((s) => s.label)).toEqual(["K5", "K6", "K7"]);
      expect(relabelGroup(next, key, "  ")).toBe(next);
    });

    it("changes a shape but keeps it inside the plan", () => {
      const { layout, key } = addShape(base(), {
        type: "rect",
        role: "other",
        label: { nl: "Bar" },
        x: 900,
        y: 100,
        width: 50,
        height: 50,
      });
      const next = updateShape(layout, key, { type: "ellipse", role: "stage", width: 500, label: null });
      expect(next.shapes[0]).toMatchObject({ type: "ellipse", role: "stage", width: 100, height: 50 });
      expect(next.shapes[0]!.label).toBeUndefined();
    });
  });

  describe("duplicating", () => {
    it("copies rows and tables below the originals with new keys and labels", () => {
      const { layout: withA, key } = withRow(3);
      const table = addTable(withA, { label: "A", type: "round", seats: 2, center: { x: 600, y: 200 } });
      const layout = table.layout;
      const copy = duplicateItems(layout, new Set([key, table.key]));
      expect(copy.keys.size).toBe(2);
      const groups = copy.layout.sections[0]!.groups;
      expect(groups.map((g) => g.label)).toEqual(["A", "A", "B", "B"]);
      expect(groups[3]!.seats.map((s) => s.label)).toEqual(["B1", "B2"]);
      expect(groups[2]!.seats[0]!.y).toBeGreaterThan(groups[0]!.seats[0]!.y);
      expect(layoutIssues(copy.layout)).toEqual([]);
      expect(LayoutSchema.parse(copy.layout)).toEqual(copy.layout);
    });
  });

  describe("zones and tags", () => {
    it("adds, changes and removes zones", () => {
      const { layout, key: rowKey } = withRow(3);
      const added = addZone(layout, { nl: "Balkon" });
      expect(added.layout.zones[1]).toMatchObject({ key: added.key, color: "#0e5a66" });
      const seats = new Set(seatKeysOf(added.layout, new Set([rowKey])).slice(0, 2));
      let next = setSeatZone(added.layout, seats, added.key);
      expect(row(next).seats.map((s) => s.zone)).toEqual([added.key, added.key, "a"]);
      next = updateZone(next, added.key, { color: "#be123c" });
      expect(next.zones[1]!.color).toBe("#be123c");
      next = deleteZone(next, added.key);
      expect(next.zones.map((z) => z.key)).toEqual(["a"]);
      expect(row(next).seats.map((s) => s.zone)).toEqual([undefined, undefined, "a"]);
      expect("zone" in row(next).seats[0]!).toBe(false);
      expect(row(setSeatZone(next, seats, null)).seats[2]!.zone).toBe("a");
    });

    it("sets and clears tags in a fixed order", () => {
      const { layout } = withRow(2);
      const seat = new Set([row(layout).seats[0]!.key]);
      let next = setSeatTag(layout, seat, "companion", true);
      next = setSeatTag(next, seat, "wheelchair", true);
      expect(row(next).seats[0]!.tags).toEqual(["wheelchair", "companion"]);
      next = setSeatTag(setSeatTag(next, seat, "wheelchair", false), seat, "companion", false);
      expect("tags" in row(next).seats[0]!).toBe(false);
    });
  });

  describe("single seats", () => {
    it("finds, moves and boxes seats", () => {
      const { layout, key } = withRow(3);
      const [first, second] = row(layout).seats;
      expect(seatAt(layout, { x: 502, y: 202 })).toBe(second!.key);
      expect(seatAt(layout, { x: 474, y: 240 })).toBeNull();
      expect(seatsInBox(layout, { x: 440, y: 190, width: 70, height: 20 })).toEqual([first!.key, second!.key]);
      expect(itemsInBox(layout, { x: 0, y: 0, width: 450, height: 200 })).toEqual([key]);
      expect(groupsOfSeats(layout, new Set([second!.key]))).toEqual([key]);
      const moved = moveSeats(layout, new Set([first!.key]), -500, 10);
      expect(row(moved).seats[0]).toMatchObject({ x: 0, y: 210 });
      expect(row(moved).seats[1]).toEqual(second);
      // Moved by hand: the row is no longer laid out from its geometry.
      expect(row(moved).geometry).toBeUndefined();
    });

    it("breaks the row where a seat is removed, and drops an empty row", () => {
      const { layout } = withRow(4);
      const seats = row(layout).seats;
      const next = deleteSeats(layout, new Set([seats[1]!.key]));
      expect(row(next).seats.map((s) => s.label)).toEqual(["1", "3", "4"]);
      expect(listSeats(next).find((s) => s.label === "1")?.rightKey).toBeNull();
      expect(listSeats(next).find((s) => s.label === "3")?.rightKey).toBe(seats[3]!.key);
      // Removing the end does not mark an aisle.
      expect(row(deleteSeats(layout, new Set([seats[3]!.key]))).seats.some((s) => s.aisleAfter)).toBe(false);
      expect(deleteSeats(layout, new Set(seats.map((s) => s.key))).sections[0]!.groups).toEqual([]);
    });
  });

  describe("plan size", () => {
    it("never cuts anything off", () => {
      const { layout } = withRow(3);
      // The last seat reaches 552 + 22 cm.
      expect(resizePlan(layout, 50, 5000)).toMatchObject({ width: 580, height: 5000 });
    });

    it("fits the plan around its content with a margin", () => {
      const { layout } = withRow(3);
      const fitted = fitPlan(layout, 60);
      // The shift is whole grid steps (seats stay on the grid): the margin is 60 ± 5.
      const box = contentBounds(fitted)!;
      expect(box.x).toBeGreaterThanOrEqual(55);
      expect(box.x).toBeLessThanOrEqual(65);
      expect(box.y).toBeGreaterThanOrEqual(55);
      expect(box.y).toBeLessThanOrEqual(65);
      expect(fitted.width).toBe(Math.ceil((box.x + box.width + 60) / 10) * 10);
      expect(layoutIssues(fitted)).toEqual([]);
    });
  });

  describe("checks before use", () => {
    it("finds overlapping seats and points at them", () => {
      const { layout, key } = withRow(3);
      const copy = duplicateItems(layout, new Set([key]));
      const onTop = moveItems(copy.layout, copy.keys, 0, -60);
      const issues = layoutIssues(onTop);
      expect(issues.map((i) => i.code)).toEqual(["overlapping_seats", "overlapping_seats", "overlapping_seats"]);
      const target = issueTarget(onTop, issues[0]!);
      expect(target.item).toBe([...copy.keys][0]);
      expect(row(onTop, 1).seats.map((s) => s.key)).toContain(target.seat);
      expect(issueTarget(onTop, { code: "no_seats", path: "" })).toEqual({});
    });
  });
});

describe("drawing previews and lookups", () => {
  const base = (): Layout => ({ ...emptyLayout(1000, 800), zones: [{ key: "a", name: { nl: "A" }, color: "#3b82f6" }] });

  it("previews a row without growing the plan or making random keys", () => {
    const input = { label: "A", count: 20, numbering: "left-to-right" as const, center: { x: 900, y: 790 } };
    const real = addRow(base(), input);
    const preview = addRow(base(), input, true);
    // The real row reaches past the edge and grows the plan; the preview leaves it as it is.
    expect(real.layout.width).toBeGreaterThan(1000);
    expect(preview.layout.width).toBe(1000);
    expect(preview.layout.height).toBe(800);
    expect(preview.key).toMatch(/^preview-/);
    const seats = listSeats(preview.layout);
    expect(new Set(seats.map((s) => s.key)).size).toBe(20);
    expect(seats.map((s) => [s.x, s.y])).toEqual(listSeats(real.layout).map((s) => [s.x, s.y]));
    const table = addTable(base(), { label: "J", type: "round", seats: 6, center: { x: 400, y: 400 } }, true);
    expect(listSeats(table.layout).every((s) => s.key.startsWith("preview-"))).toBe(true);
  });

  it("finds the box of every kind of item through the index", () => {
    let layout = addRow(base(), { label: "A", count: 4, numbering: "left-to-right", center: { x: 400, y: 100 } }).layout;
    const table = addTable(layout, { label: "J", type: "rect", seats: 4, center: { x: 400, y: 400 } });
    const shape = addShape(table.layout, { type: "rect", role: "other", x: 10, y: 20, width: 30, height: 40 });
    layout = shape.layout;
    expect(itemBounds(layout, shape.key)).toEqual({ x: 10, y: 20, width: 30, height: 40 });
    expect(itemBounds(layout, table.key)).not.toBeNull();
    expect(itemBounds(layout, "nope")).toBeNull();
    // The same answer again (it is kept per layout), and a changed layout gets its own.
    expect(itemBounds(layout, table.key)).toBe(itemBounds(layout, table.key));
    expect(itemBounds(moveItems(layout, new Set([shape.key]), 100, 0), shape.key)).toEqual({ x: 110, y: 20, width: 30, height: 40 });
  });
});

describe("near the edge of the plan", () => {
  const plan = newPlanLayout();
  const row = { label: "A", numbering: "left-to-right" as const };
  const wide = addRow(plan, { ...row, count: 10, center: { x: 1000, y: 600 } });
  const codes = (layout: Layout) => new Set(layoutIssues(LayoutSchema.parse(layout)).map((i) => i.code));

  it.each([
    ["a row placed at the left wall", addRow(plan, { ...row, count: 20, center: { x: 200, y: 600 } }).layout],
    ["a row made longer than the plan", updateRowGeometry(wide.layout, wide.key, { count: 60 })],
    ["a long row bent around the stage", addRow(plan, { ...row, count: 40, center: { x: 1000, y: 380 }, curve: "stage" }).layout],
    [
      "a block wider than the plan",
      addRowBlock(plan, { rows: 2, count: 50, curve: "straight", middleAisle: false, numbering: "left-to-right" }).layout,
    ],
  ])("can be saved, and is reported as outside the plan: %s", (_, layout) => {
    expect(codes(layout)).toContain("outside_plan");
  });

  it("keeps a new table or shape inside the plan", () => {
    const table = addTable(plan, { label: "A", type: "round", seats: 8, center: { x: 10, y: 1490 } });
    expect(codes(table.layout)).not.toContain("outside_plan");
    expect(itemBounds(table.layout, table.key)!.x).toBeGreaterThanOrEqual(0);
    const shape = addShape(plan, { type: "rect", role: "other", x: 2050, y: 100, width: 200, height: 100 });
    expect(itemBounds(shape.layout, shape.key)).toEqual({ x: 1800, y: 100, width: 200, height: 100 });
  });
});

describe("setSeatStyle", () => {
  it("keeps the style in the plan, and plans without one still validate", () => {
    const plain = emptyLayout(1000, 800);
    expect(LayoutSchema.safeParse(plain).success).toBe(true);
    expect(plain.seatStyle).toBeUndefined();
    const chairs = setSeatStyle(plain, "chair");
    expect(chairs.seatStyle).toBe("chair");
    expect(LayoutSchema.safeParse(chairs).success).toBe(true);
    expect(LayoutSchema.safeParse({ ...plain, seatStyle: "sofa" }).success).toBe(false);
  });
});
