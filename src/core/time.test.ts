import { describe, expect, it } from "vitest";
import { isPlausibleDate, nextDay, startOfDay, zonedParts, zonedTime } from "./time";

describe("startOfDay", () => {
  it("starts the day in the organization's time zone", () => {
    expect(startOfDay("2026-07-01", "Europe/Brussels").toISOString()).toBe("2026-06-30T22:00:00.000Z");
    expect(startOfDay("2026-01-01", "Europe/Brussels").toISOString()).toBe("2025-12-31T23:00:00.000Z");
    expect(startOfDay("2026-07-01", "UTC").toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });

  it("handles the nights the clocks change", () => {
    // Summer time starts on 2026-03-29 at 02:00 in Brussels; ends on 2026-10-25 at 03:00.
    expect(startOfDay("2026-03-29", "Europe/Brussels").toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(startOfDay("2026-03-30", "Europe/Brussels").toISOString()).toBe("2026-03-29T22:00:00.000Z");
    expect(startOfDay("2026-10-25", "Europe/Brussels").toISOString()).toBe("2026-10-24T22:00:00.000Z");
    expect(startOfDay("2026-10-26", "Europe/Brussels").toISOString()).toBe("2026-10-25T23:00:00.000Z");
  });

  it("refuses what is not a day", () => {
    expect(() => startOfDay("14/11/2026", "Europe/Brussels")).toThrow();
  });
});

describe("isPlausibleDate", () => {
  it("takes the years people plan and look back in, not a year typed halfway", () => {
    for (const ok of ["2027-03-14", "2000-01-01", "2100-12-31", "2027-03-14T20:00:00+01:00"]) expect(isPlausibleDate(ok)).toBe(true);
    for (const bad of ["0027-03-14", "0001-01-01T00:00:00Z", "1999-12-31", "2101-01-01", "9999-12-31"])
      expect(isPlausibleDate(bad)).toBe(false);
  });
});

describe("nextDay", () => {
  it("crosses months and years", () => {
    expect(nextDay("2026-02-28")).toBe("2026-03-01");
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
  });
});

describe("zonedTime and zonedParts", () => {
  it("turn a time in Brussels into an instant and back", () => {
    expect(zonedTime("2027-03-14", "20:00", "Europe/Brussels").toISOString()).toBe("2027-03-14T19:00:00.000Z");
    expect(zonedTime("2027-07-14", "20:00", "Europe/Brussels").toISOString()).toBe("2027-07-14T18:00:00.000Z");
    expect(zonedParts(new Date("2027-07-14T18:00:00Z"), "Europe/Brussels")).toEqual({ day: "2027-07-14", time: "20:00" });
    // Late evening UTC is already the next day in Brussels.
    expect(zonedParts(new Date("2027-07-14T22:30:00Z"), "Europe/Brussels")).toEqual({ day: "2027-07-15", time: "00:30" });
  });

  it("handle the nights the clocks change", () => {
    // 2027-03-28: 02:00 → 03:00. 02:30 does not exist: it becomes 03:30.
    expect(zonedTime("2027-03-28", "01:30", "Europe/Brussels").toISOString()).toBe("2027-03-28T00:30:00.000Z");
    expect(zonedTime("2027-03-28", "03:30", "Europe/Brussels").toISOString()).toBe("2027-03-28T01:30:00.000Z");
    expect(zonedParts(zonedTime("2027-03-28", "02:30", "Europe/Brussels"), "Europe/Brussels").time).toBe("03:30");
  });

  it("refuse what is not a time", () => {
    expect(() => zonedTime("2027-03-14", "24:00", "Europe/Brussels")).toThrow();
    expect(() => zonedTime("2027-03-14", "8:00", "Europe/Brussels")).toThrow();
  });
});
