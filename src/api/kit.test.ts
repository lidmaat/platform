import { describe, expect, it } from "vitest";
import { AddressSchema, errorResponses, safeText } from "./kit";

describe("errorResponses", () => {
  it("makes one response per status, listing every code of that status", () => {
    const responses = errorResponses("venue_not_found", "invalid_request", "venue_name_taken", "venue_in_use");
    expect(Object.keys(responses).sort()).toEqual(["400", "404", "409"]);
    expect(responses[409].description).toContain("`venue_name_taken`");
    expect(responses[409].description).toContain("`venue_in_use`");
    expect(responses[404].description).toContain("`venue_not_found`");
  });
});

describe("safeText", () => {
  const name = safeText(20);

  it("trims and keeps ordinary text, accents and emoji", () => {
    expect(name.parse("  Zoë 👩‍🎤  ")).toBe("Zoë 👩‍🎤");
  });

  it("refuses control characters, bidi overrides and zero-width spaces", () => {
    for (const bad of ["a\u0000b", "a\nb", "a\tb", "evil\u202egnp.exe", "a\u2066b", "a\u200bb", "a\ufeffb"]) {
      expect(name.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("allows line breaks when asked for", () => {
    expect(safeText(50, { multiline: true }).parse("one\ntwo")).toBe("one\ntwo");
    expect(safeText(50, { multiline: true }).safeParse("one\u0000two").success).toBe(false);
  });

  it("keeps the length limit", () => {
    expect(name.safeParse("x".repeat(21)).success).toBe(false);
  });
});

describe("AddressSchema", () => {
  const address = { street: "Kerkstraat 1", postalCode: "9000", city: "Gent" };

  it("takes a country from the list the forms offer", () => {
    expect(AddressSchema.parse({ ...address, country: "be" }).country).toBe("BE");
    for (const bad of ["<>", "BEL", "US"]) expect(AddressSchema.safeParse({ ...address, country: bad }).success, bad).toBe(false);
  });
});
