import { describe, expect, it } from "vitest";
import {
  SESSION_MAX_SECONDS,
  type Permission,
  type StartingRole,
  can,
  canGrant,
  formatSetupCode,
  inviteDays,
  isPowerful,
  isAdminRole,
  isSessionTooOld,
  normalizeSetupCode,
  permissions,
  receivesSecurityAlerts,
  recommendsTwoFactor,
  rolePermissions,
  startingPermissions,
} from "./permissions";

const role = (permissions: Permission[], key: string | null = null) => ({ permissions, key });
const starting = (key: StartingRole) => role(startingPermissions(key), key);

describe("permissions", () => {
  it("gives the admin every permission, whatever is stored", () => {
    expect(startingPermissions("admin")).toEqual(permissions);
    expect(rolePermissions("admin", [])).toEqual(permissions);
    expect(isAdminRole({ key: "admin" })).toBe(true);
  });

  // design doc 05 §6; a change here is a change to the documented matrix.
  it("starts the other roles as documented", () => {
    expect(startingPermissions("board")).toEqual(["orders.view", "reports.view", "audit.view"]);
    expect(startingPermissions("box_office")).toEqual(["orders.view", "orders.create", "tickets.scan"]);
    expect(startingPermissions("scanner")).toEqual(["tickets.scan"]);
  });

  it("keeps only the permissions the code knows, in their order", () => {
    expect(rolePermissions(null, ["tickets.scan", "gone.away", "orders.view"])).toEqual(["orders.view", "tickets.scan"]);
  });

  it("lets the board look but not change", () => {
    expect(can(starting("board"), "orders.view")).toBe(true);
    expect(can(starting("board"), "orders.create")).toBe(false);
  });

  it("calls a role powerful when it can hand out access or change the organization", () => {
    expect(isPowerful(starting("admin"))).toBe(true);
    for (const key of ["board", "box_office", "scanner"] as const) expect(isPowerful(starting(key)), key).toBe(false);
    expect(isPowerful(role(["roles.manage"]))).toBe(true);
    expect(isPowerful(role(["settings.manage"]))).toBe(true);
  });

  it("recommends 2FA, sends alerts and gives short invites to a powerful role", () => {
    expect(recommendsTwoFactor(role(["staff.manage"]))).toBe(true);
    expect(recommendsTwoFactor(starting("scanner"))).toBe(false);
    expect(receivesSecurityAlerts(starting("admin"))).toBe(true);
    expect(receivesSecurityAlerts(starting("box_office"))).toBe(false);
    expect(inviteDays(role(["staff.manage"]))).toBe(2);
    expect(inviteDays(starting("scanner"))).toBe(7);
  });

  it("lets nobody give permissions they do not have", () => {
    expect(canGrant(starting("box_office"), starting("scanner"))).toBe(true);
    expect(canGrant(starting("box_office"), starting("board"))).toBe(false);
    expect(canGrant(starting("admin"), starting("board"))).toBe(true);
  });
});

describe("isSessionTooOld", () => {
  const now = new Date("2026-11-13T12:00:00Z");
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);

  it("ends sessions older than the absolute maximum", () => {
    expect(isSessionTooOld(ago(SESSION_MAX_SECONDS - 60), now)).toBe(false);
    expect(isSessionTooOld(ago(SESSION_MAX_SECONDS + 60), now)).toBe(true);
  });
});

describe("formatSetupCode", () => {
  it("makes four groups of four unambiguous symbols", () => {
    const code = formatSetupCode(new Uint8Array(16).map((_, i) => i * 13));
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}(-[2-9A-HJKMNP-Z]{4}){3}$/);
  });

  it("skips bytes that would make some symbols more likely", () => {
    // The low five bits of 31 and 255 are 31, one past the last symbol.
    const random = new Uint8Array([...Array(4).fill(31), ...Array(4).fill(255), ...Array(16).fill(30)]);
    expect(formatSetupCode(random)).toBe("ZZZZ-ZZZZ-ZZZZ-ZZZZ");
  });

  it("makes every symbol equally likely", () => {
    const counts = new Map<string, number>();
    for (let byte = 0; byte < 256; byte++) {
      if (byte % 32 === 31) continue;
      const symbol = formatSetupCode(new Uint8Array(16).fill(byte)).charAt(0);
      counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
    }
    expect(counts.size).toBe(31);
    expect(new Set(counts.values())).toEqual(new Set([8]));
  });

  it("refuses too few usable random bytes", () => {
    expect(() => formatSetupCode(new Uint8Array(8))).toThrow();
    expect(() => formatSetupCode(new Uint8Array(32).fill(255))).toThrow();
  });
});

describe("normalizeSetupCode", () => {
  it("ignores case, spaces and dashes", () => {
    expect(normalizeSetupCode(" 7kq2-m9xa 4htr-b3zp ")).toBe("7KQ2M9XA4HTRB3ZP");
  });
});
