import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://lidmaat:lidmaat@localhost:5433/lidmaat" },
  strict: true,
  verbose: true,
});
