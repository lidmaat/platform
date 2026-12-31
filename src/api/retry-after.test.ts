import { describe, expect, it } from "vitest";
import { withRetryAfter } from "./retry-after";

describe("withRetryAfter", () => {
  it("mirrors Better Auth's X-Retry-After to the standard Retry-After", () => {
    const res = withRetryAfter(new Response("{}", { status: 429, headers: { "X-Retry-After": "42" } }));
    expect(res.headers.get("Retry-After")).toBe("42");
    expect(res.status).toBe(429);
  });

  it("leaves a response without X-Retry-After untouched", () => {
    const original = new Response("{}", { status: 200 });
    expect(withRetryAfter(original)).toBe(original);
  });

  it("does not overwrite a Retry-After that is already set", () => {
    const res = withRetryAfter(new Response("{}", { status: 429, headers: { "X-Retry-After": "42", "Retry-After": "10" } }));
    expect(res.headers.get("Retry-After")).toBe("10");
  });
});
