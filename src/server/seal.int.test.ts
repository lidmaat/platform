import { describe, expect, it } from "vitest";
import { withEnv } from "@test/helpers";
import { SealError, seal, unseal, unsealOrNull } from "./seal";

describe("seal", () => {
  it("opens what it sealed, for the same purpose only", () => {
    const sealed = seal({ key: "sk_test_1" }, "payment:stripe");
    expect(unseal(sealed, "payment:stripe")).toEqual({ key: "sk_test_1" });
    expect(() => unseal(sealed, "mail")).toThrow(SealError);
  });

  it("names the secret when a value cannot be opened, and unsealOrNull gives null instead", () => {
    const changed = seal("token", "order").replace(/\.[^.]+$/, ".AAAA");
    expect(() => unseal(changed, "order")).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => unseal("garbage", "order")).toThrow(SealError);
    expect(unsealOrNull(changed, "order")).toBeNull();
  });

  it("opens a seal made under a previous secret when it is listed in BETTER_AUTH_SECRET_PREVIOUS", async () => {
    const oldSecret = "old-secret-old-secret-old-secret-12345";
    const sealed = await withEnv({ BETTER_AUTH_SECRET: oldSecret }, () => seal({ key: "sk_test_1" }, "payment:stripe"));
    // Under the current secret alone it cannot be opened:
    expect(() => unseal(sealed, "payment:stripe")).toThrow(SealError);
    // With the old secret listed as previous it opens again:
    await withEnv({ BETTER_AUTH_SECRET_PREVIOUS: oldSecret }, () => {
      expect(unseal(sealed, "payment:stripe")).toEqual({ key: "sk_test_1" });
    });
    // New seals still use the current secret:
    await withEnv({ BETTER_AUTH_SECRET_PREVIOUS: oldSecret }, () => {
      expect(() => unseal(seal("x", "payment:stripe"), "payment:stripe")).not.toThrow();
    });
  });
});
