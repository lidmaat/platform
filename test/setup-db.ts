import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, inject } from "vitest";
import { TEMPLATE_DB } from "./global-setup";

// Runs before every integration test file: creates a fresh database from the migrated
// template and points DATABASE_URL at it, before the app's db module is loaded.

const adminUri = inject("postgresAdminUri");
const name = `test_${randomUUID().replaceAll("-", "")}`;

const admin = new Client({ connectionString: adminUri });
await admin.connect();
await admin.query(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE_DB}`);
await admin.end();

const uri = new URL(adminUri);
uri.pathname = `/${name}`;
process.env.DATABASE_URL = uri.toString();

afterAll(async () => {
  const { pool } = await import("@/db");
  await pool().end();
});
