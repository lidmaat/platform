// Completes .next/standalone (`output: "standalone"` in next.config.ts) into a folder that runs on its own, as the
// Docker image does (`pnpm build:standalone`, part of `pnpm build`). Next.js copies what its server needs, but not:
// - what the worker bundle imports: esbuild leaves packages external (`pnpm build:worker`), and Next.js only traces
//   dist/worker.mjs itself (startup.ts loads it). Traced here with the same tool Next.js uses (@vercel/nft);
// - public/ and .next/static/, which the standalone server serves once they are next to it.
// Native code (sharp) is traced for the machine that builds; the Dockerfile swaps in the one for the image's platform.
import { copyFile, cp, lstat, mkdir, readdir, readlink, rm, symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

type Trace = (files: string[], options: { base: string }) => Promise<{ fileList: Set<string>; warnings: Set<Error> }>;
// Next.js ships its own copy of @vercel/nft (no types); the version moves with Next.js.
const { nodeFileTrace } = createRequire(import.meta.url)("next/dist/compiled/@vercel/nft") as { nodeFileTrace: Trace };

const root = process.cwd();
const out = path.join(root, ".next/standalone");

async function exists(file: string): Promise<boolean> {
  return lstat(file).then(
    () => true,
    () => false,
  );
}

/** Copies one traced path as it is: a symlink stays a symlink (pnpm's node_modules is made of them). */
async function copyTraced(relative: string): Promise<boolean> {
  const from = path.join(root, relative);
  const to = path.join(out, relative);
  if (await exists(to)) return false;
  const stat = await lstat(from);
  await mkdir(path.dirname(to), { recursive: true });
  if (stat.isSymbolicLink()) await symlink(await readlink(from), to);
  else if (stat.isFile()) await copyFile(from, to);
  else return false;
  return true;
}

if (!(await exists(path.join(out, "server.js")))) throw new Error(".next/standalone/server.js is missing: run `next build` first");

const worker = ["dist/worker.mjs", "dist/worker.mjs.map"];
const { fileList, warnings } = await nodeFileTrace([path.join(root, worker[0]!)], { base: root });
for (const warning of warnings) {
  // Fine: an optional dependency that is not installed (e.g. pg-native), native libraries (sharp's libvips) the tracer
  // tries to read as JavaScript, and an ES module it first tries as a script. Anything else is worth reading.
  if (/Cannot find module|Failed to parse .*\.so[.\d]*\b|as script:/.test(warning.message)) continue;
  console.warn(`trace: ${warning.message}`);
}
// Next.js may have copied an older dist/worker.mjs (it builds before esbuild runs): always take the current one.
await mkdir(path.join(out, "dist"), { recursive: true });
for (const file of worker) await copyFile(path.join(root, file), path.join(out, file));
let added = 0;
for (const file of fileList) {
  if (await copyTraced(file)) added++;
}

// Traced by Next.js but never read by the built server: path.resolve() in src/modules/files makes the tracer take its
// folder along (sources and tests), and migrations only need the SQL and drizzle/meta/_journal.json, not the snapshots
// drizzle-kit compares against. (outputFileTracingExcludes does not reach the instrumentation trace these come from.)
await rm(path.join(out, "src"), { recursive: true, force: true });
for (const file of await readdir(path.join(out, "drizzle/meta"))) {
  if (file.endsWith("_snapshot.json")) await rm(path.join(out, "drizzle/meta", file));
}

await cp(path.join(root, "public"), path.join(out, "public"), { recursive: true });
await cp(path.join(root, ".next/static"), path.join(out, ".next/static"), { recursive: true });

console.log(`.next/standalone: ${added} files added for the worker, public/ and .next/static/ copied.`);
