import { describe, expect, it, vi } from "vitest";

const mockEnv = {
  BETTER_AUTH_SECRET: "unit-secret-unit-secret-unit-secret-1",
  BETTER_AUTH_SECRET_PREVIOUS: [] as string[],
};
vi.mock("@/env", () => ({ env: () => mockEnv }));
import { codeFromQr, ticketPublicKey, ticketQr } from "./ticket-code";

describe("ticket QR codes", () => {
  it("round-trips a code", () => {
    const qr = ticketQr("abc123");
    expect(qr).toMatch(/^v1\.abc123\.[\w-]{86}$/);
    expect(codeFromQr(qr)).toBe("abc123");
    expect(codeFromQr(`  ${qr}\n`)).toBe("abc123");
  });

  it("signs the same code the same way every time", () => {
    expect(ticketQr("abc123")).toBe(ticketQr("abc123"));
    expect(ticketPublicKey()).toBe(ticketPublicKey());
  });

  it("refuses a changed code, a changed signature and things that are no ticket", () => {
    const qr = ticketQr("abc123");
    expect(codeFromQr(qr.replace("abc123", "abc124"))).toBeNull();
    expect(codeFromQr(qr.slice(0, -3) + "AAA")).toBeNull();
    expect(codeFromQr("abc123")).toBeNull();
    expect(codeFromQr(`${qr}.x`)).toBeNull();
    expect(codeFromQr("v2.abc123.sig")).toBeNull();
    expect(codeFromQr("")).toBeNull();
  });

  it("still verifies a QR signed before a rotation when the old secret is listed as previous", () => {
    const oldSecret = "old-secret-old-secret-old-secret-12";
    const current = mockEnv.BETTER_AUTH_SECRET;
    try {
      mockEnv.BETTER_AUTH_SECRET = oldSecret;
      const qr = ticketQr("abc123");
      expect(codeFromQr(qr)).toBe("abc123");
      // After rotating without listing the old secret, the printed ticket no longer verifies:
      mockEnv.BETTER_AUTH_SECRET = current;
      expect(codeFromQr(qr)).toBeNull();
      // Listed as previous, it verifies again (and new QRs still use the current key):
      mockEnv.BETTER_AUTH_SECRET_PREVIOUS = [oldSecret];
      expect(codeFromQr(qr)).toBe("abc123");
      expect(codeFromQr(ticketQr("abc123"))).toBe("abc123");
      expect(ticketQr("abc123")).not.toBe(qr);
    } finally {
      mockEnv.BETTER_AUTH_SECRET = current;
      mockEnv.BETTER_AUTH_SECRET_PREVIOUS = [];
    }
  });
});
