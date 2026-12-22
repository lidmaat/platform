import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Every dashboard page checks access itself: the layout around it does not protect what a page
// renders, and a page added later must not forget it. Staff pages call requireStaffPage(); the few
// pages for everyone who signs in (the overview, your account) call requireUserPage(). Pages in
// auth/ are the ones you see before signing in.

const APP_DIR = path.join(import.meta.dirname, "(app)");
/** Pages for anyone signed in, staff or not. */
const FOR_EVERY_USER = ["page.tsx", "account/page.tsx", "[...missing]/page.tsx"];

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return pages(file);
    return name === "page.tsx" ? [file] : [];
  });
}

describe("dashboard pages", () => {
  const files = pages(APP_DIR).map((f) => [path.relative(APP_DIR, f), f] as const);

  it("are found", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it.each(files.filter(([name]) => !FOR_EVERY_USER.includes(name)))("%s calls requireStaffPage()", (_, file) => {
    expect(readFileSync(file, "utf8")).toMatch(/\brequireStaffPage\(/);
  });

  it.each(FOR_EVERY_USER)("%s calls requireUserPage()", (name) => {
    expect(readFileSync(path.join(APP_DIR, name), "utf8")).toMatch(/\brequireUserPage\(/);
  });
});
