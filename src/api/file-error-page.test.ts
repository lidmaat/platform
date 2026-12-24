import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "@/core/errors";

// Without a database: the page falls back to the default language when the organization cannot be read.
vi.mock("@/modules/organization", () => ({ getOrganization: async () => null }));

const { handleErrors } = await import("./app");

// A file link opened in the browser that cannot be served: a page in the visitor's language, not JSON.

function api() {
  const app = new Hono();
  handleErrors(app);
  app.get("/orders/:token/tickets.pdf", () => {
    throw new DomainError("pdf_busy");
  });
  app.get("/orders/missing/receipt.pdf", () => {
    throw new DomainError("order_not_found");
  });
  app.get("/orders/:token", () => {
    throw new DomainError("pdf_busy");
  });
  return app;
}

const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

describe("a file that cannot be served", () => {
  it("is a page with a way to try again for a person who opened the link, in their language", async () => {
    const res = await api().request("/orders/abc/tickets.pdf?locale=nl&x=1", {
      headers: { accept: BROWSER, "accept-language": "nl-BE,nl;q=0.9" },
    });
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("retry-after")).toBe("5");
    const html = await res.text();
    expect(html).toContain('<html lang="nl">');
    expect(html).toContain("Downloaden lukte niet");
    expect(html).toContain("Er worden nu veel tickets tegelijk gemaakt.");
    expect(html).toContain('href="/orders/abc/tickets.pdf?locale=nl&amp;x=1"');
  });

  it("follows the language cookie, and offers no retry when trying again cannot help", async () => {
    const res = await api().request("/orders/missing/receipt.pdf", { headers: { accept: BROWSER, cookie: "NEXT_LOCALE=en" } });
    expect(res.status).toBe(404);
    const html = await res.text();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("The download did not work");
    expect(html).not.toContain("Try again");
  });

  it("stays a problem (JSON) for a script, the app's own calls, and anything that is not a file", async () => {
    const script = await api().request("/orders/abc/tickets.pdf", { headers: { accept: "application/pdf" } });
    expect(script.headers.get("content-type")).toBe("application/problem+json");
    expect(await script.json()).toMatchObject({ status: 503, code: "pdf_busy" });

    const notAFile = await api().request("/orders/abc", { headers: { accept: BROWSER } });
    expect(notAFile.headers.get("content-type")).toBe("application/problem+json");
  });
});
