import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { PUBLIC_CLIENT_NAMESPACES } from "./client-messages";

// The pages that get only PUBLIC_CLIENT_NAMESPACES in the browser: everything in src/app outside the
// folders with their own provider. A client component they load that reads another namespace would show
// its keys instead of its texts.
const OWN_PROVIDER = ["src/app/dashboard/", "src/app/setup/", "src/app/test/", "src/app/api/"];

const root = process.cwd();
const config = ts.getParsedCommandLineOfConfigFile(
  path.join(root, "tsconfig.json"),
  {},
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
)!;
const rel = (file: string) => path.relative(root, file).split(path.sep).join("/");

function importsOf(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(path.join(root, file), "utf8"), ts.ScriptTarget.Latest, false);
  return source.statements.flatMap((node) => {
    if (
      !(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) ||
      !node.moduleSpecifier ||
      !ts.isStringLiteral(node.moduleSpecifier)
    )
      return [];
    const resolved = ts.resolveModuleName(node.moduleSpecifier.text, path.join(root, file), config.options, ts.sys).resolvedModule;
    if (!resolved || resolved.isExternalLibraryImport) return [];
    const target = rel(resolved.resolvedFileName);
    return target.startsWith("src/") && /\.tsx?$/.test(target) ? [target] : [];
  });
}

/** The namespaces a file's client code reads: useTranslations("x"), or `t("x.…")` after useTranslations(). */
function namespacesOf(code: string): string[] {
  const named = [...code.matchAll(/useTranslations(?:<[^>]*>)?\(\s*"([a-zA-Z]+)/g)].map((m) => m[1]!);
  const rooted = /useTranslations\(\s*\)/.test(code) ? [...code.matchAll(/\bt(?:\.has)?\(\s*[`"]([a-zA-Z]+)\./g)].map((m) => m[1]!) : [];
  return [...named, ...rooted];
}

describe("client messages", () => {
  it("has every namespace the buyer pages' client components read", () => {
    const pages = readdirSync(path.join(root, "src/app"), { recursive: true, encoding: "utf8" })
      .map((f) => `src/app/${f.split(path.sep).join("/")}`)
      .filter((f) => /\.tsx$/.test(f) && !f.endsWith(".test.tsx") && !OWN_PROVIDER.some((dir) => f.startsWith(dir)));
    // A file is client code when it says "use client" or a client file imports it.
    const seen = new Set<string>();
    const queue = pages.map((file) => ({ file, client: false }));
    const used = new Map<string, string>();
    const dynamic: string[] = [];
    while (queue.length) {
      const { file, client: fromClient } = queue.pop()!;
      const key = `${file}:${fromClient}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const code = readFileSync(path.join(root, file), "utf8");
      const client = fromClient || /^["']use client["']/m.test(code);
      // Server components read every namespace on the server; only client code needs it in the browser.
      if (client) {
        for (const ns of namespacesOf(code)) used.set(ns, file);
        // A dynamic namespace would not be in PUBLIC_CLIENT_NAMESPACES, so the page would render raw keys.
        // `)` is excluded so the argument-less useTranslations() (rooted t) does not count as dynamic.
        if (/useTranslations(?:<[^>]*>)?\(\s*[^"'`)\s]/.test(code)) dynamic.push(file);
      }
      queue.push(...importsOf(file).map((next) => ({ file: next, client })));
    }
    const missing = [...used].filter(([ns]) => !(PUBLIC_CLIENT_NAMESPACES as readonly string[]).includes(ns));
    expect(missing).toEqual([]);
    expect(dynamic, `useTranslations() without a string literal in client files: ${dynamic.join(", ")}`).toEqual([]);
    expect(seen.size).toBeGreaterThan(20);
  });
});
