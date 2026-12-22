import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// A client component that imports a server module by value drags the database driver and the
// environment into the browser bundle. `server-only` would
// guard that, but it also breaks the worker bundle (esbuild), so this test does it: client
// files ("use client") may import these modules for their types only.

const SERVER_MODULES = [
  "@/db",
  "@/env",
  "@/modules", // all of it, but not @/modules/files/view
  "@/server/queue",
  "@/server/logger",
  "next/headers",
];
const ALLOWED = ["@/modules/files/view"];

const isServerModule = (spec: string) =>
  !ALLOWED.includes(spec) && (spec.startsWith("node:") || SERVER_MODULES.some((m) => spec === m || spec.startsWith(`${m}/`)));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return sources(file);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [file] : [];
  });
}

/** The modules a file imports with something that survives compilation (not `import type`). */
function valueImports(code: string): string[] {
  const found: string[] = [];
  for (const match of code.matchAll(/^import\s+(?!type\s)([^;]*?)\s+from\s+["']([^"']+)["']/gm)) {
    const [, names = "", spec = ""] = match;
    const braces = /\{([^}]*)\}/.exec(names)?.[1];
    const onlyTypes =
      !names
        .replace(/\{[^}]*\}/, "")
        .replace(/,/g, "")
        .trim() &&
      braces !== undefined &&
      braces
        .split(",")
        .filter((s) => s.trim())
        .every((s) => s.trim().startsWith("type "));
    if (!onlyTypes) found.push(spec);
  }
  return found;
}

describe("client components", () => {
  const clientFiles = sources(path.join(import.meta.dirname)).filter((f) => /^\s*["']use client["']/.test(readFileSync(f, "utf8")));

  it("are found", () => {
    expect(clientFiles.length).toBeGreaterThan(20);
  });

  it.each(clientFiles.map((f) => [path.relative(import.meta.dirname, f), f]))("%s imports no server module by value", (_, file) => {
    expect(valueImports(readFileSync(file, "utf8")).filter(isServerModule)).toEqual([]);
  });
});
