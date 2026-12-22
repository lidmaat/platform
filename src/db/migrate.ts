import path from "node:path";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { logger } from "@/server/logger";
import { countSeats, readLayout } from "@/seating/layout";
import { layoutIssues } from "@/seating/rules";
import { ADVISORY_LOCKS, db, pool } from ".";
import { seatingPlan } from "./schema";

// ADVISORY_LOCKS.migrations makes concurrent instances wait instead of migrating twice.
export async function runMigrations(): Promise<void> {
  const client = await pool().connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [ADVISORY_LOCKS.migrations]);
    // On the connection that holds the lock: one connection for the whole run.
    await migrate(drizzle({ client }), { migrationsFolder: path.join(process.cwd(), "drizzle") });
    logger.info("database migrations up to date");
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCKS.migrations]).catch(() => {});
    client.release();
  }
}

/**
 * Works out seat_count and issue_count of the plans that have neither yet (0 and 0, see the
 * schema): plans from before the columns existed. SQL cannot do it, the counts need the layout
 * code, so this runs at startup instead of in the migration. A plan that was saved since has
 * its counts; the update only touches a plan whose revision is still the one it read.
 */
export async function backfillPlanCounts(): Promise<number> {
  const plans = await db()
    .select()
    .from(seatingPlan)
    .where(and(eq(seatingPlan.seatCount, 0), eq(seatingPlan.issueCount, 0)));
  for (const plan of plans) {
    const layout = readLayout(plan.draftLayout);
    await db()
      .update(seatingPlan)
      .set({ seatCount: countSeats(layout), issueCount: layoutIssues(layout).length })
      .where(and(eq(seatingPlan.id, plan.id), eq(seatingPlan.revision, plan.revision)));
  }
  if (plans.length > 0) logger.info({ plans: plans.length }, "seating plan counts filled in");
  return plans.length;
}
