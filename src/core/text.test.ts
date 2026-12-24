import { describe, expect, it } from "vitest";
import { MAX_SLUG_LENGTH, SLUG, containsPattern, resolveText, slugify, uniqueSlug, isUuid } from "./text";

describe("slugify", () => {
  it("keeps letters and digits, joined by dashes", () => {
    expect(slugify("Seizoen 2027–2028: Één!")).toBe("seizoen-2027-2028-een");
    expect(slugify("  Peter   Pan  ")).toBe("peter-pan");
    expect(slugify("Ça va, Noël?")).toBe("ca-va-noel");
  });

  it("stays short and valid", () => {
    const long = slugify("a ".repeat(100));
    expect(long.length).toBeLessThanOrEqual(MAX_SLUG_LENGTH);
    expect(long).toMatch(SLUG);
    expect(slugify("!!!")).toBe("");
  });
});

describe("uniqueSlug", () => {
  it("adds a number when the slug is taken", () => {
    expect(uniqueSlug("peter-pan", new Set())).toBe("peter-pan");
    expect(uniqueSlug("peter-pan", new Set(["peter-pan", "peter-pan-2"]))).toBe("peter-pan-3");
    expect(uniqueSlug("", new Set(), "seizoen")).toBe("seizoen");
  });

  it("never grows past the maximum length", () => {
    const base = "x".repeat(MAX_SLUG_LENGTH);
    expect(uniqueSlug(base, new Set([base]))).toHaveLength(MAX_SLUG_LENGTH);
  });
});

describe("resolveText", () => {
  it("uses the requested locale when present", () => {
    expect(resolveText({ nl: "Zaal", en: "Hall" }, "en", "nl")).toBe("Hall");
  });

  it("falls back to the organization default", () => {
    expect(resolveText({ nl: "Zaal" }, "en", "nl")).toBe("Zaal");
  });

  it("falls back to any filled value and ignores blanks", () => {
    expect(resolveText({ nl: "  ", en: "Hall" }, "nl", "nl")).toBe("Hall");
  });

  it("returns an empty string when nothing is filled in", () => {
    expect(resolveText(null, "nl", "nl")).toBe("");
    expect(resolveText({}, "nl", "nl")).toBe("");
  });
});

describe("containsPattern", () => {
  it("wraps the text in wildcards", () => {
    expect(containsPattern("peter")).toBe("%peter%");
  });

  it("keeps typed %, _ and \\ as letters", () => {
    expect(containsPattern("50%_a\\b")).toBe("%50\\%\\_a\\\\b%");
  });
});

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
