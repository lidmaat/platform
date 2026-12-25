import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { type PerformanceStatus } from "@/core/events";
import { type SubscriptionStatus } from "@/core/subscriptions";
import { type LocalizedText } from "@/core/text";
import { type Reader } from "@/db";
import { event, performance, subscription, subscriptionPerformance, venue } from "@/db/schema";

// Reading a subscription and its dates: for staff, buyers and the orders module alike.

export type SubscriptionRow = typeof subscription.$inferSelect;

export type SubscriptionDate = {
  performanceId: string;
  performanceSlug: string;
  startsAt: Date;
  status: PerformanceStatus;
  /** The seats for sale; null as long as the event is a draft. */
  versionId: string | null;
  /** Its event can be sold: not a draft, not archived. */
  live: boolean;
  eventSlug: string;
  eventTitle: LocalizedText;
  venueName: string | null;
};

/** The dates of these subscriptions, soonest first. */
export async function subscriptionDates(q: Reader, ids: readonly string[]): Promise<Map<string, SubscriptionDate[]>> {
  if (ids.length === 0) return new Map();
  const rows = await q
    .select({
      subscriptionId: subscriptionPerformance.subscriptionId,
      performanceId: performance.id,
      performanceSlug: performance.slug,
      startsAt: performance.startsAt,
      status: performance.status,
      versionId: performance.seatingPlanVersionId,
      live: sql<boolean>`${event.status} in ('published', 'closed')`,
      eventSlug: event.slug,
      eventTitle: event.title,
      venueName: venue.name,
    })
    .from(subscriptionPerformance)
    .innerJoin(performance, eq(performance.id, subscriptionPerformance.performanceId))
    .innerJoin(event, eq(event.id, performance.eventId))
    .leftJoin(venue, eq(venue.id, performance.venueId))
    .where(inArray(subscriptionPerformance.subscriptionId, [...ids]))
    .orderBy(asc(performance.startsAt), asc(performance.id));
  return Map.groupBy(rows, (r) => r.subscriptionId);
}

/** The dates a new subscriber gets a seat on: a cancelled one is left out. Refused while one of them has no seats to sell yet. */
export function datesToSell(dates: readonly SubscriptionDate[]): (SubscriptionDate & { versionId: string })[] {
  const going = dates.filter((d) => d.status === "scheduled");
  if (going.length === 0 || !going.every((d) => d.live && d.versionId)) throw new DomainError("subscription_not_on_sale");
  return going.map((d) => ({ ...d, versionId: d.versionId! }));
}

export type PublishedSubscription = SubscriptionRow & { status: Exclude<SubscriptionStatus, "draft"> };

/** A subscription a buyer may open. */
export async function findPublished(q: Reader, slug: string): Promise<PublishedSubscription | null> {
  const [row] = await q
    .select()
    .from(subscription)
    .where(and(eq(subscription.slug, slug), inArray(subscription.status, ["published", "closed"])));
  return (row as PublishedSubscription | undefined) ?? null;
}
