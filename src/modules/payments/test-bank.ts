import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { DomainError } from "@/core/errors";
import { db } from "@/db";
import { order, payment } from "@/db/schema";
import { providerById } from "./registry";
import { handleProviderEvent } from "./payments";
import { TEST_STATES } from "./providers/test";

/**
 * What the buyer does on the test payment screen: the "bank" of the test provider decides the
 * outcome, and a message goes through the same road a real provider's callback takes.
 */
export async function simulateTestOutcome(providerPaymentId: string, outcome: string): Promise<{ returnUrl: string | null }> {
  if (!providerById("test") || !(TEST_STATES as readonly string[]).includes(outcome)) throw new DomainError("not_found");
  const [row] = await db()
    .update(payment)
    .set({ providerData: sql`${payment.providerData} || ${JSON.stringify({ testState: outcome })}::jsonb` })
    .where(eq(payment.providerPaymentId, providerPaymentId))
    .returning({ data: payment.providerData, provider: payment.provider });
  if (!row || row.provider !== "test") throw new DomainError("not_found");
  await handleProviderEvent("test", { externalEventId: randomUUID(), providerPaymentId, payload: { outcome } });
  const returnUrl = row.data.returnUrl;
  return { returnUrl: typeof returnUrl === "string" ? returnUrl : null };
}

/** What the test payment screen shows, or null where there is no such screen (production, or no such payment). */
export async function findTestPayment(providerPaymentId: string) {
  if (!providerById("test")) return null;
  const [row] = await db()
    .select({ amountCents: payment.amountCents, status: payment.status, data: payment.providerData, number: order.number })
    .from(payment)
    .innerJoin(order, eq(order.id, payment.orderId))
    .where(and(eq(payment.providerPaymentId, providerPaymentId), eq(payment.provider, "test")));
  if (!row) return null;
  return {
    amountCents: row.amountCents,
    status: row.status,
    orderNumber: row.number ?? "",
    returnUrl: typeof row.data.returnUrl === "string" ? row.data.returnUrl : "/",
  };
}
