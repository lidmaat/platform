import { describe, expect, it } from "vitest";
import { parseSetupFragment } from "./setup-link";

describe("parseSetupFragment", () => {
  it("reads everything a link can carry", () => {
    const hash = "#code=abc123&org=Toneelschool%20%27t%20Fonteintje&locale=nl&name=An%20Peeters&email=an%2Bvzw%40example.org";
    expect(parseSetupFragment(hash)).toEqual({
      code: "abc123",
      organizationName: "Toneelschool 't Fonteintje",
      defaultLocale: "nl",
      adminName: "An Peeters",
      adminEmail: "an+vzw@example.org",
    });
  });

  it("works with and without the leading #, and with nothing at all", () => {
    expect(parseSetupFragment("code=x")).toEqual({ code: "x" });
    expect(parseSetupFragment("")).toEqual({});
    expect(parseSetupFragment("#")).toEqual({});
  });

  it("leaves out what is too long, empty or not a known language", () => {
    const hash = `#code=${"a".repeat(257)}&org=%20%20&locale=xx&name=${"n".repeat(101)}&email=${"e".repeat(255)}`;
    expect(parseSetupFragment(hash)).toEqual({});
  });

  it("ignores everything it does not know", () => {
    expect(parseSetupFragment("#code=x&password=secret&role=admin")).toEqual({ code: "x" });
  });
});
