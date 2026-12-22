import { describe, expect, it } from "vitest";
import { bestSeats } from "./best";
import { emptyLayout, type Layout } from "./layout";

/** Rows of seats `a1`..: `rows` is the number of seats per row, 50 apart, rows 90 apart (row A at the top). */
function plan(rows: number[], zones: Record<string, string> = {}): Layout {
  const layout = emptyLayout();
  layout.sections = [
    {
      key: "s",
      label: {},
      groups: rows.map((n, r) => ({
        kind: "row" as const,
        key: `r${r}`,
        label: String.fromCharCode(65 + r),
        seats: Array.from({ length: n }, (_, i) => {
          const key = `${String.fromCharCode(97 + r)}${i + 1}`;
          return { key, label: String(i + 1), x: i * 50, y: r * 90, zone: zones[key] ?? "z" };
        }),
      })),
    },
  ] as Layout["sections"];
  return layout;
}

const freeExcept =
  (...taken: string[]) =>
  (key: string) =>
    !taken.includes(key);

describe("bestSeats", () => {
  it("takes the middle of the front row", () => {
    expect(bestSeats(plan([6, 6]), 2, freeExcept())).toEqual(["a3", "a4"]);
  });

  it("goes a row back rather than leave a single seat", () => {
    // a1+a2 is fine but far to the side; a4+a5 and a5+a6 would leave one seat alone.
    expect(bestSeats(plan([6, 6]), 2, freeExcept("a3"))).toEqual(["b3", "b4"]);
  });

  it("leaves a single seat when nothing else is left", () => {
    expect(bestSeats(plan([4]), 2, freeExcept("a1"))).toEqual(["a2", "a3"]);
  });

  it("starts from the stage's front edge", () => {
    const layout = plan([6, 6]);
    // A stage below the plan, facing up: row B is nearest.
    layout.stage = { shape: "rect", x: 125, y: 400, width: 300, depth: 100, facing: "up" };
    expect(bestSeats(layout, 2, freeExcept())).toEqual(["b3", "b4"]);
  });

  it("stays in the zone asked for, also when the zone starts mid-row", () => {
    const layout = plan([6, 6], { a4: "vip", a5: "vip", a6: "vip" });
    // As near to the middle either way; a4+a5 would leave a6 alone at the end of the row.
    expect(bestSeats(layout, 2, freeExcept(), "vip")).toEqual(["a5", "a6"]);
    expect(bestSeats(layout, 3, freeExcept("a5"), "vip")).toBeNull();
  });

  it("finds nothing when no run is long enough", () => {
    expect(bestSeats(plan([3, 3]), 4, freeExcept())).toBeNull();
    expect(bestSeats(plan([3]), 0, freeExcept())).toBeNull();
  });
});
