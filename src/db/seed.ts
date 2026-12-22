import { logger } from "@/server/logger";
import { pool } from "@/db";
import { stopQueue } from "@/server/queue";
import { seedDemo } from "./seed-demo";

// `pnpm db:seed`: demo data for development (src/db/seed-demo.ts). Never in production.

async function main() {
  const report = await seedDemo();
  for (const item of report.created) console.log(`+ ${item}`);
  for (const item of report.skipped) console.log(`= ${item} (already there)`);
  if (report.admin) {
    console.log(`\nNew admin: ${report.admin.email}`);
    console.log(`Password (shown only now): ${report.admin.password}`);
  }
}

// Checked before anything reads the configuration or connects.
if (process.env.NODE_ENV === "production") {
  console.error("db:seed adds demo data and is not meant for production.");
  process.exitCode = 1;
} else {
  main()
    .catch((err: unknown) => {
      logger.error({ err }, "seed failed");
      process.exitCode = 1;
    })
    .finally(async () => {
      await stopQueue().catch(() => {});
      await pool().end();
    });
}
