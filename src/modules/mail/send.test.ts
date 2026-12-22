import { describe, expect, it, vi } from "vitest";
import { seal, unseal } from "./send";

vi.mock("@/env", () => ({ env: () => ({ BETTER_AUTH_SECRET: "unit-secret-unit-secret-unit-secret-1" }) }));

describe("seal", () => {
  const value = { name: "An", token: "one-time-token-123" };

  it("hides the value and gives it back", () => {
    const sealed = seal(value, "test");
    expect(sealed).not.toContain("one-time-token-123");
    expect(Buffer.from(sealed.split(".")[2]!, "base64url").toString()).not.toContain("one-time");
    expect(unseal(sealed, "test")).toEqual(value);
  });

  it("differs every time (random IV)", () => {
    expect(seal(value, "test")).not.toBe(seal(value, "test"));
  });

  it("refuses a changed value or another purpose", () => {
    const [iv, tag, body] = seal(value, "test").split(".");
    const flipped = Buffer.from(body!, "base64url");
    flipped[0] = flipped[0]! ^ 1;
    expect(() => unseal([iv!, tag!, flipped.toString("base64url")].join("."), "test")).toThrow();
    expect(() => unseal(seal(value, "test"), "other")).toThrow();
    expect(() => unseal("nonsense", "test")).toThrow();
  });
});
