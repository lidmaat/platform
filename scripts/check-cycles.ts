// Fails when files in src import each other in a circle (`pnpm lint:cycles`, run in CI). In a cycle
// one of the files runs before the other has loaded, so a value it imports can still be undefined.
// Only runtime imports count: `import type` and `import()` load nothing up front. ESLint's
// import/no-cycle does the same, but takes minutes on this code base; this takes seconds.
import { readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = process.cwd();

// Drizzle tables point at each other through callbacks (`references(() => order.id)`), which only
// run after every file has loaded: a cycle there is harmless.
const ignored = (file: string) => file.startsWith("src/db/schema/");

const config = ts.getParsedCommandLineOfConfigFile(
  path.join(root, "tsconfig.json"),
  {},
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
);
if (!config) throw new Error("tsconfig.json could not be read");

const files = readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" })
  .map((f) => path.join("src", f).split(path.sep).join("/"))
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith(".d.ts") && !ignored(f));

/** The files in src that `file` imports at runtime. */
function importsOf(file: string): string[] {
  const source = ts.createSourceFile(file, ts.sys.readFile(path.join(root, file)) ?? "", ts.ScriptTarget.Latest, false);
  const specifiers: string[] = [];
  for (const node of source.statements) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const typeOnly =
        clause?.isTypeOnly ||
        (clause &&
          !clause.name &&
          clause.namedBindings &&
          ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.length > 0 &&
          clause.namedBindings.elements.every((e) => e.isTypeOnly));
      if (!typeOnly && ts.isStringLiteral(node.moduleSpecifier)) specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const typeOnly =
        node.isTypeOnly ||
        (node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.every((e) => e.isTypeOnly));
      if (!typeOnly) specifiers.push(node.moduleSpecifier.text);
    }
  }
  return specifiers.flatMap((specifier) => {
    const resolved = ts.resolveModuleName(specifier, path.join(root, file), config!.options, ts.sys).resolvedModule;
    if (!resolved || resolved.isExternalLibraryImport) return [];
    const target = path.relative(root, resolved.resolvedFileName).split(path.sep).join("/");
    return target.startsWith("src/") && !ignored(target) ? [target] : [];
  });
}

const graph = new Map(files.map((f) => [f, importsOf(f)]));

// Tarjan: every strongly connected group of more than one file (or a file importing itself) is a cycle.
const index = new Map<string, number>();
const low = new Map<string, number>();
const stack: string[] = [];
const onStack = new Set<string>();
const cycles: string[][] = [];
function visit(file: string) {
  index.set(file, index.size);
  low.set(file, index.get(file)!);
  stack.push(file);
  onStack.add(file);
  for (const next of graph.get(file) ?? []) {
    if (!index.has(next)) {
      visit(next);
      low.set(file, Math.min(low.get(file)!, low.get(next)!));
    } else if (onStack.has(next)) low.set(file, Math.min(low.get(file)!, index.get(next)!));
  }
  if (low.get(file) !== index.get(file)) return;
  const group: string[] = [];
  let member: string;
  do {
    member = stack.pop()!;
    onStack.delete(member);
    group.push(member);
  } while (member !== file);
  if (group.length > 1 || graph.get(file)?.includes(file)) cycles.push(group.sort());
}
for (const file of files) if (!index.has(file)) visit(file);

if (cycles.length > 0) {
  for (const group of cycles) console.error(`Import cycle between:\n${group.map((f) => `  ${f}`).join("\n")}\n`);
  console.error("Move what both sides need into a file that neither of them imports.");
  process.exit(1);
}
console.log(`No import cycles in ${files.length} files.`);

// Module-level cycles are tolerated (modules may import each other's files, eslint.config.mjs), but
// they are fragile: one barrel import on the wrong side turns them into a hard file-level cycle.
// Reported as warnings so they stay visible.
const moduleOf = (file: string): string | null => {
  const m = /^src\/modules\/([^/]+)\//.exec(file);
  return m?.[1] ?? null;
};
const moduleGraph = new Map<string, Set<string>>();
for (const [file, deps] of graph) {
  const from = moduleOf(file);
  if (!from) continue;
  for (const dep of deps) {
    const to = moduleOf(dep);
    if (to && to !== from) {
      const existing = moduleGraph.get(from);
      if (existing) existing.add(to);
      else moduleGraph.set(from, new Set([to]));
    }
  }
}
const moduleCycles: string[][] = [];
const mIndex = new Map<string, number>();
const mLow = new Map<string, number>();
const mStack: string[] = [];
const mOnStack = new Set<string>();
function visitModule(mod: string) {
  mIndex.set(mod, mIndex.size);
  mLow.set(mod, mIndex.get(mod)!);
  mStack.push(mod);
  mOnStack.add(mod);
  for (const next of moduleGraph.get(mod) ?? []) {
    if (!mIndex.has(next)) {
      visitModule(next);
      mLow.set(mod, Math.min(mLow.get(mod)!, mLow.get(next)!));
    } else if (mOnStack.has(next)) mLow.set(mod, Math.min(mLow.get(mod)!, mIndex.get(next)!));
  }
  if (mLow.get(mod) !== mIndex.get(mod)) return;
  const group: string[] = [];
  let member: string;
  do {
    member = mStack.pop()!;
    mOnStack.delete(member);
    group.push(member);
  } while (member !== mod);
  if (group.length > 1 || (moduleGraph.get(mod)?.has(mod) ?? false)) moduleCycles.push(group.sort());
}
for (const mod of moduleGraph.keys()) if (!mIndex.has(mod)) visitModule(mod);
for (const group of moduleCycles) console.warn(`Module-level cycle (tolerated, but fragile): ${group.join(" ⇄ ")}`);
