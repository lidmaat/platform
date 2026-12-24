import { describe, expect, it } from "vitest";
import { ZONE_COLORS } from "@/seating/modify";
import { faintOnPlan, NO_ZONE } from "./plan-drawing";

describe("faintOnPlan", () => {
  it("flags a zone color too light to see on the plan (under 3:1)", () => {
    expect(faintOnPlan("#fde68a")).toBe(true);
    expect(faintOnPlan("#94a3b8")).toBe(true);
  });

  it("passes the colors new zones get, and the grey of seats without a zone", () => {
    for (const color of [...ZONE_COLORS, NO_ZONE]) expect(faintOnPlan(color), color).toBe(false);
  });
});
