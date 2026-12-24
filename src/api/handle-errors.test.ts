import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { logger } from "@/server/logger";

// The error page falls back to the default language when the organization cannot be read.
vi.mock("@/modules/organization", () => ({ getOrganization: async () => null }));

const { handleErrors } = await import("./app");

function api() {
  const app = new Hono();
  handleErrors(app);
  app.get("/db-down", () => {
    // What drizzle/pg throw when the connection is lost: the driver's error in `cause`, with its SQLSTATE.
    const cause = Object.assign(new Error("connection terminated"), { code: "08006" });
    throw new Error("query failed", { cause });
  });
  app.get("/db-restarting", () => {
    const cause = Object.assign(new Error("the database system is shutting down"), { code: "57P01" });
    throw new Error("query failed", { cause });
  });
  app.get("/pool-timeout", () => {
    const cause = new Error("timeout exceeded when trying to connect");
    throw new Error("query failed", { cause });
  });
  app.get("/bad-text/:code", (c) => {
    // A NUL character in text (22021) or in jsonb (22P05): Postgres refuses to store it.
    throw new Error("query failed", { cause: Object.assign(new Error("invalid text"), { code: c.req.param("code") }) });
  });
  app.get("/other", () => {
    throw new Error("some bug");
  });
  app.get("/items/:token", () => {
    throw new Error("some bug");
  });
  return app;
}

describe("handleErrors maps database connection loss to 503", () => {
  it.each(["/db-down", "/db-restarting", "/pool-timeout"])("%s answers 503 database_unavailable", async (path) => {
    const res = await api().request(path);
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("database_unavailable");
  });

  it("other errors stay 500 internal_error", async () => {
    const res = await api().request("/other");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe("internal_error");
  });
});

describe("handleErrors maps text the database cannot hold to 400", () => {
  it.each(["22021", "22P05"])("%s answers invalid_request", async (code) => {
    const res = await api().request(`/bad-text/${code}`);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_request");
  });
});

describe("handleErrors logs an unhandled error", () => {
  it("with the route, not the path with a token in it", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    await api().request("/items/secret-token-value");
    expect(error).toHaveBeenLastCalledWith(expect.objectContaining({ route: "/items/:token", method: "GET" }), "unhandled API error");
    expect(JSON.stringify(error.mock.lastCall)).not.toContain("secret-token-value");
  });
});
