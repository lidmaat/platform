import { describe, expect, it } from "vitest";
import { DomainError, ERRORS, type ErrorCode } from "./errors";

describe("ERRORS", () => {
  const entries = Object.entries(ERRORS) as [ErrorCode, readonly [number, string]][];

  it("has snake_case codes, an HTTP error status and an English detail for each", () => {
    for (const [code, [status, detail]] of entries) {
      expect(code, code).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(status, code).toBeGreaterThanOrEqual(400);
      expect(status, code).toBeLessThan(600);
      expect(detail.trim(), code).not.toBe("");
    }
  });

  it("keeps the basics of the contract", () => {
    expect(ERRORS.not_signed_in[0]).toBe(401);
    expect(ERRORS.forbidden[0]).toBe(403);
    expect(ERRORS.internal_error[0]).toBe(500);
    expect(ERRORS.database_unavailable[0]).toBe(503);
  });
});

describe("DomainError", () => {
  it("carries its code and the problems, and uses the code as message", () => {
    const err = new DomainError("publish_blocked", [{ path: "title", message: "missing" }]);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("DomainError");
    expect(err.code).toBe("publish_blocked");
    expect(err.message).toBe("publish_blocked");
    expect(err.problems).toEqual([{ path: "title", message: "missing" }]);
  });

  it("has no problems by default", () => {
    expect(new DomainError("not_found").problems).toEqual([]);
  });
});
