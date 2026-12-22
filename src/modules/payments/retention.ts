import { and, isNotNull, lt } from "drizzle-orm";
import { db } from "@/db";
import { webhookEvent } from "@/db/schema";

/** Processed provider messages are kept this long (to see what came in), then removed: they may carry buyer data. */
export const WEBHOOK_RETENTION_DAYS = 90;

/** Removes processed provider messages older than WEBHOOK_RETENTION_DAYS. Unprocessed ones stay: they still need a look. */
export async function pruneWebhookEvents(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - WEBHOOK_RETENTION_DAYS * 24 * 3600_000);
  const removed = await db()
    .delete(webhookEvent)
    .where(and(isNotNull(webhookEvent.processedAt), lt(webhookEvent.receivedAt, cutoff)))
    .returning({ id: webhookEvent.id });
  return removed.length;
}
