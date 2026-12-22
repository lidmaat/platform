import path from "node:path";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import type { TestProject } from "vitest/node";

// Integration tests: one PostgreSQL container for the whole run. The migrated database is
// the template from which every test file gets its own empty copy (test/setup-db.ts).

export const TEMPLATE_DB = "lidmaat_template";

declare module "vitest" {
  export interface ProvidedContext {
    postgresAdminUri: string;
  }
}

let container: StartedPostgreSqlContainer | undefined;

export async function setup(project: TestProject) {
  container = await new PostgreSqlContainer("postgres:18").withDatabase(TEMPLATE_DB).start();
  const uri = container.getConnectionUri();

  const client = new Client({ connectionString: uri });
  await client.connect();
  await migrate(drizzle({ client }), { migrationsFolder: path.resolve(import.meta.dirname, "../drizzle") });
  await client.end();

  // Any database other than the template, so the template has no open connections.
  const admin = new URL(uri);
  admin.pathname = "/postgres";
  project.provide("postgresAdminUri", admin.toString());
}

export async function teardown() {
  await container?.stop();
}
