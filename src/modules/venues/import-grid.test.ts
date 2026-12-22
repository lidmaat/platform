import { describe, expect, it } from "vitest";
import { MAX_NAME_LENGTH } from "@/core/constants";
import tsjb from "@/seating/fixtures/tsjb-grid.json";
import { layoutIssues } from "@/seating/rules";
import { countSeats, LayoutSchema, listSeats } from "@/seating/layout";
import { GridImportFailed, importGridLayout } from "./import-grid";

describe("importGridLayout (toneelschool)", () => {
  const { name, layout } = importGridLayout(tsjb);

  it("turns the grid into a valid plan of 11 tables", () => {
    expect(name).toBe("Zaalplan 1");
    expect(LayoutSchema.parse(layout)).toEqual(layout);
    expect(layoutIssues(layout)).toEqual([]);
    const tables = layout.sections[0]!.groups;
    expect(tables.map((t) => t.label)).toEqual(["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"]);
    expect(tables.map((t) => t.seats.length)).toEqual([10, 10, 10, 16, 10, 10, 10, 10, 10, 10, 10]);
    expect(countSeats(layout)).toBe(116);
  });

  it("keeps the labels for the tickets and puts the stage at the bottom", () => {
    const j = layout.sections[0]!.groups.find((t) => t.label === "J")!;
    expect(j.seats.map((s) => s.label)).toEqual(["J5", "J6", "J7", "J8", "J9", "J10", "J1", "J2", "J3", "J4"]);
    // Two 60 cm cells minus a little room on each side.
    expect(j.kind === "table" && j.shape).toMatchObject({ type: "rect", width: 108 });
    const stage = layout.stage!;
    expect(stage.facing).toBe("up");
    expect(stage.y - stage.depth).toBeGreaterThan(Math.max(...listSeats(layout).map((s) => s.y)));
    // Blocks of 6 with an aisle between: 13 columns.
    expect(layout.width).toBe(60 * 2 + 13 * 60);
  });

  it("keeps a name from the file only when it would pass as a name typed in the editor", () => {
    const named = (naam: string) => importGridLayout({ ...tsjb, info: { ...tsjb.info, naam } }).name;
    expect(named("  Grote zaal ")).toBe("Grote zaal");
    expect(named("Zaal ‮A")).toBe("Zaalplan");
    expect(named("Zaal\nA")).toBe("Zaalplan");
    expect(named("x".repeat(MAX_NAME_LENGTH + 1))).toBe("Zaalplan");
  });

  it("explains what it cannot read", () => {
    const broken = { info: {}, TLayout: [[["A1", "??", "BTL"]]] };
    try {
      importGridLayout(broken);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(GridImportFailed);
      expect((err as GridImportFailed).problems).toEqual([
        { code: "unknown_cell", row: 1, column: 2, cell: "??" },
        { code: "table_incomplete", table: "A" },
        { code: "table_incomplete", table: "B" },
      ]);
    }
  });
});
