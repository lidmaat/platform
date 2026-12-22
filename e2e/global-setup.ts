import { randomBytes } from "node:crypto";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { E2E_PORT } from "../playwright.config";

// Starts a PostgreSQL container and the built app for the end-to-end tests: the standalone server
// (.next/standalone/server.js), as in the Docker image. It migrates the database when it starts. Stops both afterwards.

export const SETUP_TOKEN = "e2e-setup-token-e2e-setup-token";

/** Newest change under these paths (files and folders, recursively), in ms. */
function newestChange(paths: string[]): number {
  let newest = 0;
  for (const p of paths) {
    if (!existsSync(p)) continue;
    const info = statSync(p);
    newest = Math.max(newest, info.mtimeMs);
    if (info.isDirectory()) newest = Math.max(newest, newestChange(readdirSync(p).map((name) => path.join(p, name))));
  }
  return newest;
}

/** The tests run the built app: refuse a build older than the code, it would test old code. */
function checkBuild(root: string) {
  const built = [path.join(root, ".next/BUILD_ID"), path.join(root, ".next/standalone/dist/worker.mjs")];
  if (!built.every((p) => existsSync(p))) throw new Error("No build found: run pnpm build first.");
  const builtAt = Math.min(...built.map((p) => statSync(p).mtimeMs));
  const changedAt = newestChange(["src", "drizzle", "public", "next.config.ts", "package.json"].map((p) => path.join(root, p)));
  if (changedAt > builtAt) throw new Error("The build is older than the code: run pnpm build first.");
}

export default async function globalSetup() {
  checkBuild(path.resolve(import.meta.dirname, ".."));
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer("postgres:18").withDatabase("lidmaat_e2e").start();
  const server: ChildProcess = spawn("node", [".next/standalone/server.js"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_MANUAL_SIG_HANDLE: "true",
      PORT: String(E2E_PORT),
      // The standalone server listens on HOSTNAME, which some shells and CI runners set to the machine's name.
      HOSTNAME: "0.0.0.0",
      APP_URL: `http://localhost:${E2E_PORT}`,
      DATABASE_URL: container.getConnectionUri(),
      BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
      SETUP_TOKEN,
      // No mail is sent in these tests; production only wants it configured.
      SMTP_URL: "smtp://localhost:2525",
      MAIL_FROM: "e2e@lidmaat.test",
      STORAGE_DIR: mkdtempSync(path.join(tmpdir(), "lidmaat-e2e-")),
      LOG_LEVEL: "warn",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });

  // Ready when the API answers.
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`The server stopped (exit code ${server.exitCode}); did you run pnpm build?`);
    try {
      if ((await fetch(`http://localhost:${E2E_PORT}/api/v1/health`)).ok) break;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) throw new Error("The server did not start within 60 s.");
    await new Promise((r) => setTimeout(r, 300));
  }

  // The tests that need a login without a staff role set one up in the database (e2e/dashboard.spec.ts).
  process.env.E2E_DATABASE_URL = container.getConnectionUri();

  return async () => {
    // The server first, so it does not log the database going away.
    const exited = new Promise((resolve) => server.once("exit", resolve));
    server.kill();
    await exited;
    await container.stop();
  };
}
