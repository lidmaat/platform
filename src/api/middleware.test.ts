import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { logger } from "@/server/logger";
import { accessLog, limitBody } from "./middleware";

vi.mock("@/server/logger", () => ({ logger: { info: vi.fn(), debug: vi.fn() } }));

const logApp = new Hono()
  .use("*", accessLog)
  .get("/ping", (c) => c.text("pong"))
  .get("/invites/:token", (c) => c.text("ok"));

describe("accessLog", () => {
  it("gives every answer a request id", async () => {
    const res = await logApp.request("http://localhost/ping");
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("keeps the id a proxy sent", async () => {
    const res = await logApp.request("http://localhost/ping", { headers: { "x-request-id": "proxy-abc-12345" } });
    expect(res.headers.get("x-request-id")).toBe("proxy-abc-12345");
  });

  it("does not repeat an id that could hurt a log", async () => {
    const res = await logApp.request("http://localhost/ping", { headers: { "x-request-id": 'bad id with spaces "quoted"' } });
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("logs the route, not the path with a token in it or the query", async () => {
    await logApp.request("http://localhost/invites/secret-token-value?x=1");
    expect(logger.info).toHaveBeenLastCalledWith(
      expect.objectContaining({ route: "/invites/:token", method: "GET", status: 200 }),
      "api request",
    );
    expect(JSON.stringify(vi.mocked(logger.info).mock.lastCall)).not.toContain("secret-token-value");
  });
});

const bodyApp = new Hono()
  .onError((err, c) => c.text(err.message, err.message === "too large" ? 413 : 500))
  .use(
    "*",
    limitBody(10, () => {
      throw new Error("too large");
    }),
  )
  .all("*", async (c) => c.text(`${c.req.method} ${await c.req.text()}`));

const stream = (text: string) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      if (text) controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });

/**
 * Like the request Next.js hands to a route handler: not an instance of Node's Request,
 * and from a browser without Content-Length when there is no body.
 */
function foreignRequest(method: string, body: string) {
  const real = new Request("http://localhost/x", { method, body: stream(body), duplex: "half" } as RequestInit);
  return { url: real.url, method, headers: new Headers(), body: real.body, signal: real.signal } as unknown as Request;
}

describe("limitBody", () => {
  it("lets a body without Content-Length through (DELETE from a browser)", async () => {
    const res = await bodyApp.fetch(foreignRequest("DELETE", ""));
    expect(await res.text()).toBe("DELETE ");
    expect(res.status).toBe(200);
  });

  it("keeps a streamed body that fits", async () => {
    const res = await bodyApp.fetch(foreignRequest("POST", '{"a":1}'));
    expect(await res.text()).toBe('POST {"a":1}');
  });

  it("refuses a streamed body over the limit", async () => {
    expect((await bodyApp.fetch(foreignRequest("POST", "x".repeat(11)))).status).toBe(413);
  });

  it("trusts Content-Length when there is one", async () => {
    const res = await bodyApp.request("http://localhost/x", { method: "POST", body: "x".repeat(11), headers: { "content-length": "11" } });
    expect(res.status).toBe(413);
  });
});
