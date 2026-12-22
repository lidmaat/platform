import { describe, expect, it } from "vitest";
import { needsLogin } from "./proxy";

describe("needsLogin", () => {
  it("sends a visitor without a session cookie from every dashboard path to the login", () => {
    for (const path of ["/dashboard", "/dashboard/", "/dashboard/tickets/orders", "/dashboard/does-not-exist"]) {
      expect(needsLogin(path, false), path).toBe(true);
    }
  });

  it("leaves the login pages, other paths and visitors with a cookie alone", () => {
    for (const path of [
      "/dashboard/auth",
      "/dashboard/auth/login",
      "/dashboard/auth/invite/abc",
      "/",
      "/e/x",
      "/dashboards",
      "/api/v1/me",
    ]) {
      expect(needsLogin(path, false), path).toBe(false);
    }
    expect(needsLogin("/dashboard/tickets/orders", true)).toBe(false);
  });
});
