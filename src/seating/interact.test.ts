import { describe, expect, it } from "vitest";
import { addRow } from "./edit";
import { snap, STAGE_KEY } from "./items";
import { emptyLayout, newPlanLayout } from "./layout";
import {
  anchorsOf,
  closeGroup,
  gapsAround,
  HISTORY_LIMIT,
  record,
  redo,
  snapLines,
  snapPoint,
  snapShift,
  startHistory,
  undo,
} from "./interact";

describe("guides", () => {
  // Step 10g: snapping guides and the distances shown while dragging.

  describe("snapping", () => {
    it("lands on the hall's middle and quarters, else on the grid", () => {
      const layout = emptyLayout(2000, 1500);
      expect(snapPoint(layout, { x: 1004, y: 300 }, 8, snap)).toEqual({
        point: { x: 1000, y: 300 },
        guides: [{ axis: "x", at: 1000, kind: "plan" }],
      });
      expect(snapPoint(layout, { x: 497, y: 752 }, 8, snap).point).toEqual({ x: 500, y: 750 });
      // Too far from any line: the grid.
      expect(snapPoint(layout, { x: 1234, y: 333 }, 8, snap)).toEqual({ point: { x: 1230, y: 330 }, guides: [] });
      // And onto the walls.
      expect(snapPoint(layout, { x: 1995, y: 6 }, 8, snap).point).toEqual({ x: 2000, y: 0 });
    });

    it("puts a new row one row pitch behind the last, centred on the stage", () => {
      const plan = newPlanLayout();
      const { layout } = addRow(plan, { label: "A", count: 10, numbering: "left-to-right", center: { x: 1000, y: 460 } });
      const { point, guides } = snapPoint(layout, { x: 1006, y: 546 }, 8, snap);
      expect(point).toEqual({ x: 1000, y: 550 });
      expect(guides).toContainEqual({ axis: "y", at: 550, kind: "pitch" });
      // The stage's middle and the hall's middle are one line: shown once, as the stage.
      expect(guides.filter((g) => g.axis === "x")).toEqual([{ axis: "x", at: 1000, kind: "stage" }]);
    });

    it("aligns a dragged item's edges with the others, leaving itself out", () => {
      let layout = addRow(emptyLayout(2000, 1500), { label: "A", count: 4, numbering: "left-to-right", center: { x: 400, y: 400 } }).layout;
      const b = addRow(layout, { label: "B", count: 4, numbering: "left-to-right", center: { x: 900, y: 700 } });
      layout = b.layout;
      const keys = new Set([b.key]);
      const lines = snapLines(layout, keys);
      expect(lines.some((l) => l.axis === "x" && l.at === 900)).toBe(false);
      // B's left edge (900 - 78 - 22 = 800) comes within 3 cm of A's (300) after moving 497 to the left;
      // then its middle and right edge line up with A's too.
      const { dx, dy, guides } = snapShift(anchorsOf(layout, keys), lines, -497, 3, 8, snap);
      expect([dx, dy]).toEqual([-500, 0]);
      expect(guides.map((g) => [g.axis, g.at])).toEqual([
        ["x", 300],
        ["x", 400],
        ["x", 500],
      ]);
    });

    it("prefers the hall's lines over an item's edge about as near", () => {
      const lines = [
        { axis: "x" as const, at: 1006, kind: "item" as const },
        { axis: "x" as const, at: 1000, kind: "plan" as const },
      ];
      expect(snapShift({ x: [1003], y: [] }, lines, 0, 0, 8).dx).toBe(-3);
      // Clearly nearer: the edge.
      expect(snapShift({ x: [1005], y: [] }, lines, 0, 0, 8).dx).toBe(1);
    });
  });

  describe("gaps", () => {
    it("measure to the nearest item in line, else to the wall", () => {
      const plan = newPlanLayout();
      const { layout, key } = addRow(plan, { label: "A", count: 4, numbering: "left-to-right", center: { x: 1000, y: 460 } });
      const box = anchorsOf(layout, new Set([key]));
      const gaps = gapsAround(
        layout,
        { x: box.x[0]!, y: box.y[0]!, width: box.x[2]! - box.x[0]!, height: box.y[2]! - box.y[0]! },
        new Set([key]),
      );
      // Left and right to the walls, up to the stage (front at 300), down to the wall.
      expect(gaps.map((g) => g.length)).toEqual([900, 900, 138, 1018]);
      expect(gaps[2]).toMatchObject({ from: { x: 1000, y: 300 }, to: { x: 1000, y: 438 } });
      // Without the stage in the way, up is the wall.
      expect(gapsAround(layout, { x: 900, y: 438, width: 200, height: 44 }, new Set([key, STAGE_KEY]))[2]!.length).toBe(438);
    });
  });
});

describe("history", () => {
  describe("history", () => {
    it("undoes and redoes, and a new change drops the redo steps", () => {
      let h = record(record(startHistory("a"), "b"), "c");
      h = undo(h);
      expect(h.present).toBe("b");
      expect(redo(h).present).toBe("c");
      h = record(undo(h), "x");
      expect([h.past, h.present, h.future]).toEqual([["a"], "x", []]);
      expect(undo(undo(h)).present).toBe("a");
      expect(redo(h)).toBe(h);
    });

    it("merges changes in one group into one step", () => {
      let h = startHistory(0);
      for (const v of [1, 2, 3]) h = record(h, v, "drag-1");
      expect(h.past).toEqual([0]);
      h = record(closeGroup(h), 4, "drag-1");
      expect(h.past).toEqual([0, 3]);
      expect(undo(h).present).toBe(3);
    });

    it("ignores no-op changes and keeps a limited past", () => {
      const start = startHistory(0);
      expect(record(start, 0)).toBe(start);
      let h = start;
      for (let i = 1; i <= HISTORY_LIMIT + 10; i++) h = record(h, i);
      expect(h.past).toHaveLength(HISTORY_LIMIT);
      expect(h.past[0]).toBe(10);
    });
  });
});
