import { describe, expect, it } from "vitest";
import { isUuid } from "./uuid";

describe("isUuid", () => {
  it("takes a UUID in either case", () => {
    expect(isUuid("019e0000-0000-7000-8000-00000000000a")).toBe(true);
    expect(isUuid("019E0000-0000-7000-8000-00000000000A")).toBe(true);
  });

  it("refuses what only looks like one", () => {
    for (const value of [
      "",
      "-".repeat(36),
      "a".repeat(36),
      "019e0000-0000-7000-8000-00000000000g",
      " 019e0000-0000-7000-8000-00000000000a",
    ]) {
      expect(isUuid(value)).toBe(false);
    }
  });
});
