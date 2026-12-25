import { describe, expect, it } from "vitest";
import {
  clampView,
  facingAngle,
  fullView,
  layOutRow,
  nearestSeat,
  panBy,
  pointAroundStage,
  revealPoint,
  zoomAt,
  zoomLevel,
} from "./geometry";
import { type RowGeometry, type Stage } from "./layout";

describe("viewport and navigation", () => {
  const size = { width: 1000, height: 500 };

  describe("viewport", () => {
    it("zooms around a point that stays in place", () => {
      const view = zoomAt(fullView(size), 2, { x: 250, y: 100 }, size);
      expect(view).toEqual({ x: 125, y: 50, width: 500, height: 250 });
      expect(zoomLevel(view, size)).toBe(2);
    });

    it("stays between 1× and 8×, and inside the plan", () => {
      expect(zoomAt(fullView(size), 0.5, { x: 500, y: 250 }, size)).toEqual(fullView(size));
      expect(zoomLevel(zoomAt(fullView(size), 100, { x: 0, y: 0 }, size), size)).toBe(8);
      const zoomed = zoomAt(fullView(size), 4, { x: 990, y: 490 }, size);
      expect(zoomed.x + zoomed.width).toBeLessThanOrEqual(1000);
      expect(panBy(zoomed, 5000, 5000, size)).toMatchObject({ x: 750, y: 375 });
      expect(clampView({ x: -50, y: 0, width: 2000, height: 1000 }, size)).toMatchObject({ x: -500, y: -250 });
    });

    it("works the same in a frame that does not start at the plan's corner", () => {
      const frame = { x: 300, y: 100, width: 400, height: 200 };
      expect(fullView(frame)).toEqual(frame);
      expect(zoomAt(fullView(frame), 0.5, { x: 500, y: 200 }, frame)).toEqual(frame);
      const zoomed = zoomAt(fullView(frame), 2, { x: 300, y: 100 }, frame);
      expect(zoomed).toEqual({ x: 300, y: 100, width: 200, height: 100 });
      expect(panBy(zoomed, 5000, 5000, frame)).toMatchObject({ x: 500, y: 200 });
      expect(panBy(zoomed, -5000, -5000, frame)).toMatchObject({ x: 300, y: 100 });
    });

    it("moves just enough to show a focused seat", () => {
      const view = { x: 0, y: 0, width: 250, height: 125 };
      expect(revealPoint(view, { x: 100, y: 50 }, 20, size)).toEqual(view);
      expect(revealPoint(view, { x: 400, y: 50 }, 20, size)).toMatchObject({ x: 170, y: 0 });
    });
  });

  describe("nearestSeat", () => {
    // A row of three and a seat below the middle one.
    const seats = [
      { key: "a", x: 100, y: 100 },
      { key: "b", x: 140, y: 100 },
      { key: "c", x: 180, y: 100 },
      { key: "d", x: 145, y: 140 },
    ];

    it("goes to the next seat in line", () => {
      expect(nearestSeat(seats[1]!, "right", seats)?.key).toBe("c");
      expect(nearestSeat(seats[1]!, "left", seats)?.key).toBe("a");
      expect(nearestSeat(seats[1]!, "down", seats)?.key).toBe("d");
      expect(nearestSeat(seats[3]!, "up", seats)?.key).toBe("b");
    });

    it("stops at the edge", () => {
      expect(nearestSeat(seats[2]!, "right", seats)).toBeNull();
      expect(nearestSeat(seats[0]!, "up", seats)).toBeNull();
    });
  });
});

describe("seats around the stage", () => {
  const stage: Stage = { shape: "arc", x: 5000, y: 0, width: 1200, depth: 400, facing: "down" };

  // The arc length was once found by walking 240 steps for every seat. This is that code, as
  // the reference the table and binary search must agree with to the last digit.
  function referenceTheta(a: number, b: number, length: number): number {
    const steps = 240;
    const max = Math.PI * 0.6;
    const step = max / steps;
    let walked = 0;
    for (let i = 0; i < steps; i++) {
      const ds = Math.hypot(a * Math.cos((i + 0.5) * step), b * Math.sin((i + 0.5) * step)) * step;
      if (walked + ds >= length) return i * step + ((length - walked) / ds) * step;
      walked += ds;
    }
    return max;
  }
  const round1 = (v: number) => Math.round(v * 10) / 10;
  const referencePoint = (distance: number, along: number) => {
    const a = stage.width / 2 + distance;
    const b = stage.depth + distance;
    const theta = referenceTheta(a, b, Math.abs(along)) * Math.sign(along);
    return { x: round1(stage.x + a * Math.sin(theta)), y: round1(stage.y + b * Math.cos(theta)) };
  };

  it("keeps every seat of 5,000 where it was", () => {
    // 50 rows of 100 seats, from just in front of the stage to far back, plus the ends of the arc.
    let count = 0;
    for (let row = 0; row < 50; row++) {
      const distance = 100 + row * 60;
      for (let seat = 0; seat < 100; seat++) {
        const along = (seat - 49.5) * 52 * 3;
        expect(pointAroundStage(stage, stage.x, distance, along)).toEqual(referencePoint(distance, along));
        count++;
      }
    }
    expect(count).toBe(5000);
    for (const along of [0, 1e-9, 1e6, -1e6]) expect(pointAroundStage(stage, stage.x, 300, along)).toEqual(referencePoint(300, along));
  });

  it("lays out a row of seats again without touching seats that did not move", () => {
    const geometry: RowGeometry = {
      x: 5000,
      y: 900,
      count: 100,
      seatWidth: 52,
      curve: "stage",
      numbering: "left-to-right",
      firstNumber: 1,
    };
    const key = (() => {
      let n = 0;
      return () => `s-${n++}`;
    })();
    const row = layOutRow({ kind: "row", key: "row-a", label: "A", geometry, seats: [] }, stage, key);
    expect(row.seats).toHaveLength(100);
    // Nothing changed: the very same row comes back.
    expect(layOutRow(row, stage, key)).toBe(row);
    // The row moved sideways: every seat moved, none is reused, and they keep their keys.
    const moved = layOutRow({ ...row, geometry: { ...geometry, x: 5100 } }, stage, key);
    expect(moved.seats.map((s) => s.key)).toEqual(row.seats.map((s) => s.key));
    expect(moved.seats.some((s, i) => s === row.seats[i])).toBe(false);
    // One seat renumbered: the other 99 are the same objects.
    const renumbered = layOutRow({ ...row, seats: row.seats.map((s, i) => (i === 7 ? { ...s, label: "x" } : s)) }, stage, key);
    expect(renumbered.seats.filter((s, i) => s === row.seats[i])).toHaveLength(99);
  });
});

describe("facingAngle", () => {
  const stage = (shape: "arc" | "rect", facing: "down" | "up" = "down") =>
    ({ shape, x: 1000, y: facing === "down" ? 0 : 1500, width: 800, depth: 300, facing }) as const;

  it("is 0 without a stage and straight in front of it", () => {
    expect(facingAngle(undefined, 10, 10)).toBe(0);
    expect(facingAngle(stage("rect"), 1000, 900)).toBe(0);
    expect(facingAngle(stage("arc"), 1000, 900)).toBe(0);
  });

  it("turns in towards the stage from the sides (clockwise = right)", () => {
    // Left of the stage looks right (positive), right of it looks left (negative).
    expect(facingAngle(stage("rect"), 200, 300)).toBeCloseTo(90);
    expect(facingAngle(stage("rect"), 1800, 300)).toBeCloseTo(-90);
    expect(facingAngle(stage("arc"), 400, 600)).toBeGreaterThan(0);
    expect(facingAngle(stage("arc"), 1600, 600)).toBeLessThan(0);
  });

  it("looks down when the audience sits above the stage", () => {
    expect(Math.abs(facingAngle(stage("rect", "up"), 1000, 600))).toBeCloseTo(180);
  });
});
