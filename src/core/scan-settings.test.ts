import { describe, expect, it } from "vitest";
import { parseScanSettings, scanSettingsCookie, SCAN_SETTINGS_COOKIE } from "./scan-settings";

const ID = "123e4567-e89b-42d3-a456-426614174000";

describe("parseScanSettings", () => {
  it("is no settings without a value", () => {
    expect(parseScanSettings(undefined)).toBeNull();
    expect(parseScanSettings(null)).toBeNull();
    expect(parseScanSettings("")).toBeNull();
  });

  it("is no settings for anything that is not one performance id", () => {
    expect(parseScanSettings("garbage")).toBeNull();
    expect(parseScanSettings("{}")).toBeNull();
    expect(parseScanSettings(JSON.stringify({ performanceId: "not-a-uuid" }))).toBeNull();
    expect(parseScanSettings(JSON.stringify({ performanceId: 42 }))).toBeNull();
    expect(parseScanSettings(JSON.stringify([ID]))).toBeNull();
    expect(parseScanSettings(JSON.stringify({ performanceId: ID, extra: "ignored" }))).toEqual({ performanceId: ID });
  });

  it("reads the raw JSON the cookie holds", () => {
    expect(parseScanSettings(JSON.stringify({ performanceId: ID }))).toEqual({ performanceId: ID });
  });

  it("reads the encoded JSON scanSettingsCookie writes", () => {
    const encoded = encodeURIComponent(JSON.stringify({ performanceId: ID }));
    expect(parseScanSettings(encoded)).toEqual({ performanceId: ID });
  });

  it("survives a stray percent", () => {
    expect(parseScanSettings("100% sure")).toBeNull();
  });
});

describe("scanSettingsCookie", () => {
  it("sets the cookie on the whole site for a year, encoded", () => {
    const cookie = scanSettingsCookie({ performanceId: ID }, false);
    expect(cookie.startsWith(`${SCAN_SETTINGS_COOKIE}=`)).toBe(true);
    expect(cookie).toContain(encodeURIComponent(JSON.stringify({ performanceId: ID })));
    expect(cookie).toContain("path=/");
    expect(cookie).toContain("max-age=31536000");
    expect(cookie).toContain("samesite=lax");
    expect(cookie).not.toContain("secure");
  });

  it("adds secure on https", () => {
    expect(scanSettingsCookie({ performanceId: ID }, true)).toContain("secure");
  });

  it("round-trips through parseScanSettings", () => {
    const cookie = scanSettingsCookie({ performanceId: ID }, false);
    const value = cookie.slice(0, cookie.indexOf(";"));
    expect(parseScanSettings(value.slice(value.indexOf("=") + 1))).toEqual({ performanceId: ID });
  });
});
