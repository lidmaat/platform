import { describe, expect, it } from "vitest";
import { nextInLine, offerUntil } from "./waiting-list";

describe("the waiting list", () => {
  it("offers to the first one whose number fits", () => {
    const [an, bo, cis] = [{ quantity: 4 }, { quantity: 2 }, { quantity: 1 }];
    expect(nextInLine([an, bo, cis], 4)).toBe(an);
    expect(nextInLine([an, bo, cis], 3)).toBe(bo);
    expect(nextInLine([an, bo, cis], 0)).toBeNull();
    expect(nextInLine([], Infinity)).toBeNull();
  });

  it("lets an offer end when the sales do", () => {
    const now = new Date("2027-07-01T10:00:00Z");
    const end = (iso: string) => offerUntil(now, 24, new Date(iso)).toISOString();
    expect(end("2027-07-10T10:00:00Z")).toBe("2027-07-02T10:00:00.000Z");
    expect(end("2027-07-01T18:00:00Z")).toBe("2027-07-01T18:00:00.000Z");
  });
});
