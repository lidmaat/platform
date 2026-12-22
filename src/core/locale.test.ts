import { describe, expect, it } from "vitest";
import { negotiateLocale, parseAcceptLanguage } from "./locale";

describe("parseAcceptLanguage", () => {
  it("orders by quality and drops regions", () => {
    expect(parseAcceptLanguage("en;q=0.5,nl-BE,fr;q=0.8")).toEqual(["nl", "fr", "en"]);
  });

  it("ignores empty headers, wildcards and q=0", () => {
    expect(parseAcceptLanguage(null)).toEqual([]);
    expect(parseAcceptLanguage("*, de;q=0")).toEqual([]);
  });
});

describe("negotiateLocale", () => {
  const both = ["nl", "en"] as const;

  it("prefers the cookie", () => {
    expect(negotiateLocale({ cookie: "en", acceptLanguage: "nl", enabled: both, fallback: "nl" })).toBe("en");
  });

  it("then the browser", () => {
    expect(negotiateLocale({ acceptLanguage: "fr, en;q=0.9", enabled: both, fallback: "nl" })).toBe("en");
  });

  it("then the organization default", () => {
    expect(negotiateLocale({ acceptLanguage: "de", enabled: both, fallback: "nl" })).toBe("nl");
  });

  it("never picks a language the organization does not offer", () => {
    expect(negotiateLocale({ cookie: "en", acceptLanguage: "en", enabled: ["nl"], fallback: "nl" })).toBe("nl");
    expect(negotiateLocale({ cookie: "xx", enabled: both, fallback: "en" })).toBe("en");
  });
});
