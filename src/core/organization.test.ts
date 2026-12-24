import { describe, expect, it } from "vitest";
import {
  brandPalette,
  canonicalTimeZone,
  contrastRatio,
  isPublicWebsiteUrl,
  normalizeEnterpriseNumber,
  oppositeColor,
  DEFAULT_BRAND_COLOR,
  timeZoneOptions,
  vatNumberFor,
} from "./organization";

describe("normalizeEnterpriseNumber", () => {
  it("formats a valid number, whatever the input looks like", () => {
    // 0403.170.701 is a real, valid KBO number (check digits 01).
    for (const input of ["0403170701", "0403.170.701", "BE 0403 170 701", "403170701", "be0403.170.701"]) {
      expect(normalizeEnterpriseNumber(input)).toBe("0403.170.701");
    }
  });

  it("rejects wrong check digits and wrong lengths", () => {
    expect(normalizeEnterpriseNumber("0403.170.702")).toBeNull();
    expect(normalizeEnterpriseNumber("12345")).toBeNull();
    expect(normalizeEnterpriseNumber("2403.170.701")).toBeNull();
    expect(normalizeEnterpriseNumber("")).toBeNull();
  });

  it("gives the matching VAT number", () => {
    expect(vatNumberFor("0403.170.701")).toBe("BE0403170701");
  });
});

describe("brand color contrast", () => {
  it("computes WCAG ratios", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1);
  });

  it("tells whether white text stays readable", () => {
    expect(contrastRatio(DEFAULT_BRAND_COLOR, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#ffd400", "#ffffff")).toBeLessThan(4.5); // bright yellow
  });

  it("keeps a readable brand color as it is", () => {
    expect(brandPalette("#0E5A66").brand).toBe("#0e5a66");
  });

  it("darkens a light brand color until buttons and text on the page are readable", () => {
    for (const color of ["#ffd400", "#ffffff", "#e3ded3", "#ff0000", "#22c55e", "#0e5a66", "#000000"]) {
      const { brand, dark, tint } = brandPalette(color);
      expect(contrastRatio(brand, "#ffffff"), color).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(brand, "#faf8f3"), color).toBeGreaterThanOrEqual(4.5);
      // Secondary buttons and badges: dark text on the tint.
      expect(contrastRatio(dark, tint), color).toBeGreaterThanOrEqual(4.5);
    }
    expect(brandPalette("#ffd400").brand).not.toBe("#ffd400");
  });
});

describe("oppositeColor", () => {
  it("always contrasts at least 3:1 with the color itself and is a different color (WCAG 1.4.11)", () => {
    // The zone colors a plan offers, the grey of seats without a zone, the demo theatre's zones,
    // and the awkward middle cases.
    const colors = [
      "#0e5a66",
      "#b45309",
      "#7c3aed",
      "#be123c",
      "#15803d",
      "#1d4ed8",
      "#475569",
      "#a21caf",
      "#64748b",
      "#0e7490",
      "#000000",
      "#ffffff",
      "#808080",
      "#ff0000",
    ];
    for (const color of colors) {
      const opposite = oppositeColor(color);
      expect(opposite, color).toMatch(/^#[0-9a-f]{6}$/);
      expect(opposite, color).not.toBe(color);
      expect(contrastRatio(color, opposite), color).toBeGreaterThanOrEqual(3);
    }
  });

  it("turns a dark zone color into a light opposite of the other hue, and the other way round", () => {
    // The demo theatre's stalls (amber) and balcony (teal): both get a light opposite.
    expect(oppositeColor("#b45309")).toBe("#c5e4fc");
    expect(oppositeColor("#0e7490")).toBe("#fad2c7");
    expect(oppositeColor("#000000")).toBe("#e0e0e0");
    expect(oppositeColor("#ffffff")).toBe("#292929");
  });

  it("leaves a non-hex color (a CSS variable) unchanged", () => {
    expect(oppositeColor("var(--brand-dark)")).toBe("var(--brand-dark)");
  });
});

describe("canonicalTimeZone", () => {
  it("spells a known zone one way", () => {
    expect(canonicalTimeZone("Europe/Brussels")).toBe("Europe/Brussels");
    expect(canonicalTimeZone(" europe/brussels ")).toBe("Europe/Brussels");
    expect(canonicalTimeZone("utc")).toBe("UTC");
    expect(canonicalTimeZone("GMT")).toBe("UTC");
  });

  it("refuses unknown zones and fixed offsets (no summer time)", () => {
    expect(canonicalTimeZone("Mars/Olympus")).toBeNull();
    expect(canonicalTimeZone("+01:00")).toBeNull();
    expect(canonicalTimeZone("")).toBeNull();
  });
});

describe("timeZoneOptions", () => {
  it("lists Belgium and its neighbours first, each zone once", () => {
    const zones = timeZoneOptions();
    expect(zones[0]).toBe("Europe/Brussels");
    expect(new Set(zones).size).toBe(zones.length);
  });

  it("keeps a saved zone the runtime no longer lists", () => {
    expect(timeZoneOptions("Europe/Old_Name")[0]).toBe("Europe/Old_Name");
    expect(timeZoneOptions("Europe/Brussels")).toEqual(timeZoneOptions());
  });
});

describe("isPublicWebsiteUrl", () => {
  it("accepts an https address with a domain name", () => {
    for (const ok of ["https://www.deplanken.be", "https://deplanken.be/over-ons?x=1", "https://sub.example.co.uk"])
      expect(isPublicWebsiteUrl(ok), ok).toBe(true);
  });

  it("refuses what is not a public website", () => {
    const bad = [
      "http://deplanken.be",
      "https://user:pass@deplanken.be",
      "https://127.0.0.1",
      "https://[::1]",
      "https://169.254.169.254/x",
      "https://localhost",
      "https://app.localhost",
      "https://intranet",
      "https://xn--pple-43d.com",
      "https://аpple.com",
      "javascript:alert(1)",
      "not a url",
    ];
    for (const url of bad) expect(isPublicWebsiteUrl(url), url).toBe(false);
  });
});

describe("the default brand color", () => {
  it("is the one globals.css paints with: the two are kept equal by this test", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    expect(/--brand:\s*(#[0-9a-f]{6})/i.exec(css)?.[1]).toBe(DEFAULT_BRAND_COLOR);
  });
});
