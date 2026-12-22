import { describe, expect, it } from "vitest";
import { defaultNameCard, fittedSize, nameOnCard, placeText, seatOnCard, sheetLayout } from "./name-cards";

describe("sheetLayout", () => {
  it("puts business cards upright, two by five", () => {
    expect(sheetLayout({ widthMm: 85, heightMm: 55, gapMm: 0 })).toEqual({
      landscape: false,
      pageWidthMm: 210,
      pageHeightMm: 297,
      columns: 2,
      rows: 5,
      leftMm: 20,
      topMm: 11,
    });
  });

  it("counts the gap between cards, not around them", () => {
    const layout = sheetLayout({ widthMm: 88, heightMm: 56, gapMm: 10 });
    expect([layout.columns, layout.rows]).toEqual([2, 4]);
    expect(layout.leftMm).toBeCloseTo((210 - 186) / 2);
  });

  it("lies the page down when more cards fit", () => {
    const layout = sheetLayout({ widthMm: 130, heightMm: 90, gapMm: 0 });
    expect(layout.landscape).toBe(true);
    expect([layout.columns, layout.rows]).toEqual([2, 2]);
  });
});

describe("nameOnCard", () => {
  it("writes the name in each style", () => {
    expect(nameOnCard("last_initial", "jan", "Janssens")).toBe("Janssens J.");
    expect(nameOnCard("full", "Jan", "Van den Sande")).toBe("Jan Van den Sande");
    expect(nameOnCard("first", "Jan", "Janssens")).toBe("Jan");
  });

  it("copes with a missing first name", () => {
    expect(nameOnCard("last_initial", " ", "Janssens")).toBe("Janssens");
    expect(nameOnCard("first", "", "Janssens")).toBe("Janssens");
  });
});

describe("seatOnCard", () => {
  it("writes a seat short", () => {
    expect(seatOnCard({ groupKind: "row", groupLabel: "A", label: "12" })).toBe("A12");
    expect(seatOnCard({ groupKind: "row", groupLabel: "3", label: "12" })).toBe("3-12");
    expect(seatOnCard({ groupKind: "table", groupLabel: "4", label: "2" })).toBe("4.2");
  });
});

describe("fittedSize", () => {
  const field = defaultNameCard().fields[0]!;

  it("keeps the size when the text fits", () => {
    expect(fittedSize("Janssens J.", field, 85)).toBe(field.size);
  });

  it("makes a long text smaller, never below the minimum", () => {
    const size = fittedSize("Van den Bossche-Verstraeten M.", field, 85);
    expect(size).toBeLessThan(field.size);
    expect(fittedSize("x".repeat(500), field, 85)).toBe(4);
  });
});

describe("placeText", () => {
  it("keeps a smaller text on the same line", () => {
    const field = { ...defaultNameCard().fields[0]!, y: 0.5 };
    const short = placeText("Pijl K.", field, { widthMm: 85, heightMm: 55 });
    const long = placeText("Van den Bossche-Verstraeten M.", field, { widthMm: 85, heightMm: 55 });
    expect(long.fontSize).toBeLessThan(short.fontSize);
    expect(long.top + long.fontSize * 0.8).toBeCloseTo(short.top + short.fontSize * 0.8);
  });
});
