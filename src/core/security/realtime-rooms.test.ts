import { describe, expect, it } from "vitest";
import { type StartingRole, startingPermissions } from "./permissions";
import { adminRoomRefusal, canFollowPerformance, parseRoom } from "./realtime-rooms";

describe("parseRoom", () => {
  it("reads the public room names", () => {
    expect(parseRoom("demo")).toEqual({ kind: "demo" });
    expect(parseRoom("performance:peter-pan/2027-06-12-2000")).toEqual({
      kind: "performance",
      eventSlug: "peter-pan",
      performanceSlug: "2027-06-12-2000",
    });
    expect(parseRoom("admin:orders")).toEqual({ kind: "admin", topic: "orders" });
    const token = "A".repeat(43);
    expect(parseRoom(`order:${token}`)).toEqual({ kind: "order", token });
  });

  it("refuses anything else, ids included", () => {
    for (const name of [
      "",
      "performance:0190f5a2-7c1e-7cc0-8f3e-2d6b1c9a4e10",
      "performance:peter-pan",
      "performance:peter-pan/x/y",
      "performance:Peter-Pan/x",
      `performance:${"a".repeat(61)}/x`,
      "admin:toString",
      "admin:secrets",
      "order:abc",
      `order:${"A".repeat(42)}`,
      `order:${"A".repeat(44)}`,
      `order:${"A".repeat(42)}!`,
      "order:0190f5a2-7c1e-7cc0-8f3e-2d6b1c9a4e10",
      "demo2",
    ]) {
      expect(parseRoom(name), name).toBeNull();
    }
  });
});

const sale = { eventStatus: "published", visibility: "public", performanceStatus: "scheduled" } as const;
const viewer = (key: StartingRole) => ({
  role: { id: key, key, name: {}, permissions: startingPermissions(key) },
});
const admin = viewer("admin");

describe("canFollowPerformance", () => {
  it("lets buyers follow what they can buy", () => {
    expect(canFollowPerformance(sale, null)).toBe(true);
    expect(canFollowPerformance({ ...sale, visibility: "unlisted" }, null)).toBe(true);
    expect(canFollowPerformance({ ...sale, eventStatus: "draft" }, null)).toBe(false);
    expect(canFollowPerformance({ ...sale, visibility: "private" }, null)).toBe(false);
    expect(canFollowPerformance({ ...sale, performanceStatus: "cancelled" }, null)).toBe(false);
  });

  it("lets staff with the live seating overview follow drafts too", () => {
    const draft = { ...sale, eventStatus: "draft" } as const;
    expect(canFollowPerformance(draft, admin)).toBe(true);
    expect(canFollowPerformance(draft, viewer("box_office"))).toBe(true);
    expect(canFollowPerformance(draft, viewer("board"))).toBe(true);
    expect(canFollowPerformance(draft, viewer("scanner"))).toBe(false);
  });
});

describe("adminRoomRefusal", () => {
  it("needs a session and the permission", () => {
    expect(adminRoomRefusal("orders", null)).toBe("not_signed_in");
    expect(adminRoomRefusal("orders", { role: null })).toBe("forbidden");
    expect(adminRoomRefusal("orders", viewer("scanner"))).toBe("forbidden");
    expect(adminRoomRefusal("orders", admin)).toBeNull();
    expect(adminRoomRefusal("orders", viewer("box_office"))).toBeNull();
  });
});
