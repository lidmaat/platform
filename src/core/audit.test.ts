import { describe, expect, it } from "vitest";
import { AUDIT_GROUPS, diffChanges, REDACTED, snapshot } from "./audit";

describe("diffChanges", () => {
  it("keeps only the fields that changed", () => {
    expect(
      diffChanges(
        { name: "De Planken", brandColor: "#0e5a66", enabledLocales: ["nl", "en"], websiteUrl: "https://a.be" },
        { name: "De Planken", brandColor: "#123456", enabledLocales: ["nl", "en"], websiteUrl: null, legalForm: undefined },
      ),
    ).toEqual({ brandColor: { from: "#0e5a66", to: "#123456" }, websiteUrl: { from: "https://a.be" } });
  });

  it("compares lists and objects by value", () => {
    expect(diffChanges({ address: { city: "Gent" } }, { address: { city: "Gent" } })).toEqual({});
    expect(diffChanges({ enabledLocales: ["nl"] }, { enabledLocales: ["nl", "en"] })).toEqual({
      enabledLocales: { from: ["nl"], to: ["nl", "en"] },
    });
  });

  it("never records secrets, only that they changed", () => {
    expect(diffChanges({ password: "old" }, { password: "new", apiToken: "abc", role: "board" })).toEqual({
      password: { from: REDACTED, to: REDACTED },
      apiToken: { to: REDACTED },
      role: { to: "board" },
    });
  });

  it("records new things as they are", () => {
    expect(snapshot({ email: "jan@deplanken.be", role: "box_office", inviteToken: "x" })).toEqual({
      email: { to: "jan@deplanken.be" },
      role: { to: "box_office" },
      inviteToken: { to: REDACTED },
    });
  });
});

describe("AUDIT_GROUPS", () => {
  it("lists every action group once", () => {
    expect(AUDIT_GROUPS).toEqual([
      "organization",
      "settings",
      "staff",
      "role",
      "account",
      "venue",
      "season",
      "event",
      "waiting_list",
      "subscription",
      "discount",
      "payment_provider",
      "order",
    ]);
  });
});
