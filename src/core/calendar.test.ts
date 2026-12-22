import { describe, expect, it } from "vitest";
import { monthOf, monthsOf, monthWeeks, weekdayOf } from "./calendar";

describe("weekdayOf", () => {
  it("counts from Monday", () => {
    expect(weekdayOf("2026-11-23")).toBe(0);
    expect(weekdayOf("2026-11-29")).toBe(6);
  });
});

describe("monthsOf", () => {
  it("lists each month once, in order", () => {
    expect(monthsOf(["2026-12-05", "2026-11-27", "2026-11-28", "2026-12-06"])).toEqual(["2026-11", "2026-12"]);
    expect(monthOf("2026-11-27")).toBe("2026-11");
  });
});

describe("monthWeeks", () => {
  it("fills weeks from Monday to Sunday with empty cells around the month", () => {
    // November 2026 starts on a Sunday and has 30 days: 6 weeks.
    const weeks = monthWeeks("2026-11");
    expect(weeks).toHaveLength(6);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(weeks[0]).toEqual([null, null, null, null, null, null, "2026-11-01"]);
    expect(weeks[5]).toEqual(["2026-11-30", null, null, null, null, null, null]);
  });
  it("has no empty week when the month fits exactly", () => {
    // February 2027 starts on a Monday and has 28 days.
    const weeks = monthWeeks("2027-02");
    expect(weeks).toHaveLength(4);
    expect(weeks.flat().every((d) => d !== null)).toBe(true);
  });
  it("knows leap years", () => {
    expect(monthWeeks("2028-02").flat().filter(Boolean)).toHaveLength(29);
  });
});
