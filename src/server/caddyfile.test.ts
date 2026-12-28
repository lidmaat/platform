import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROUTES } from "@/core/constants";

// The Caddyfile (compose.prod.yaml) keeps secrets out of its access log by rewriting the request URI. Its regex lists
// the paths that carry a token; when a path moves (as /admin did to /dashboard), the token would be logged without
// anyone noticing. This test applies that regex to the app's own routes.

const caddyfile = readFileSync(path.resolve(import.meta.dirname, "../../Caddyfile"), "utf8");
const [, pattern, replacement] = caddyfile.match(/request>uri regexp `([^`]+)` "([^"]+)"/) ?? [];

/** What Caddy writes to its log for `uri` (Go's RE2 and JavaScript agree on this pattern). */
const logged = (uri: string) =>
  uri.replace(new RegExp(pattern!, "g"), (_m, path?: string, query?: string) =>
    replacement!.replace("$1", path ?? "").replace("$2", query ?? ""),
  );

const SECRET = "Zk3pQ9vT2mLw8RcYh5NdJ1sGf4UeAo6i";

describe("the Caddyfile access log filter", () => {
  it("is there", () => {
    expect(pattern).toBeDefined();
  });

  it("filters both logs: the access log, and what Caddy itself reports (a 502 holds the address too)", () => {
    expect(caddyfile.match(/^\tlog \{\n\t\timport private_log$/gm)).toHaveLength(2);
    expect(caddyfile).toMatch(/\n\{\n[^}]*log \{\n\t\timport private_log/);
  });

  it("leaves no token of a link sent to a person in the log", () => {
    for (const uri of [
      ROUTES.order(SECRET),
      ROUTES.invite(SECRET),
      ROUTES.resetPassword(SECRET),
      `/api/v1/invites/${SECRET}`,
      `/api/v1/orders/${SECRET}/payments`,
      `/api/auth/reset-password/${SECRET}?callbackURL=%2Fdashboard`,
      `/api/v1/realtime/stream?room=order:${SECRET}`,
    ]) {
      expect(logged(uri), uri).not.toContain(SECRET);
    }
  });

  it("keeps ordinary paths readable", () => {
    expect(logged(ROUTES.scan)).toBe(ROUTES.scan);
    expect(logged(ROUTES.publicEvent("pinokkio"))).toBe("/e/pinokkio");
  });
});
