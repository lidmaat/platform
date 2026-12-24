import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { NOT_FREE_SEAT_STATUSES, type SeatStatus } from "@/core/events";
import { subscriptionSale, type SubscriptionSale } from "@/core/subscriptions";
import { type LocalizedText } from "@/core/text";
import { db } from "@/db";
import { performanceSeat, seat, subscription } from "@/db/schema";
import { type CheckoutTicketType } from "@/modules/events/public";
import { frozenLayout } from "@/modules/events/frozen-layout";
import { liveStatus } from "@/modules/events/places";
import { subscriptionRates } from "@/modules/events/ticket-types";
import { type Layout } from "@/seating/layout";
import { findPublished, type SubscriptionDate, subscriptionDates } from "./read";

// What buyers see of subscriptions: the published ones, their dates and which seats are free on every one of them.

export type SubscriptionPage = {
  slug: string;
  name: LocalizedText;
  description: LocalizedText;
  sale: SubscriptionSale;
  salesStartAt: Date | null;
  dates: SubscriptionDate[];
  /** The rates buyers can choose; a price is for one seat on all dates. */
  rates: CheckoutTicketType[];
  /** Null while one of its dates has no seats to sell. */
  layout: Layout | null;
};

export async function findSubscriptionPage(slug: string, now = new Date()): Promise<SubscriptionPage | null> {
  const row = await findPublished(db(), slug);
  if (!row) return null;
  const [dates, rates] = await Promise.all([subscriptionDates(db(), [row.id]), subscriptionRates(row.id)]);
  const own = dates.get(row.id) ?? [];
  const going = own.filter((d) => d.status === "scheduled");
  const ready = going.length > 0 && going.every((d) => d.live && d.versionId);
  const sale = subscriptionSale(row, own, now);
  return {
    slug: row.slug,
    name: row.name,
    description: row.description,
    sale: sale === "open" && !ready ? "closed" : sale,
    salesStartAt: row.salesStartAt,
    dates: own,
    rates: rates
      .filter((r) => r.visibility === "public")
      .map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        priceCents: r.priceCents,
        zonePrices: r.zonePrices,
        early: null,
        persons: 1,
        minPerOrder: null,
        maxPerOrder: null,
        requiresAttendeeName: r.requiresAttendeeName,
        flexDates: null,
        dates: null,
      })),
    layout: ready ? await frozenLayout(db(), going[0]!.versionId!) : null,
  };
}

/** The seats that are not free on every date, by key. Where dates differ, what the desk cannot sell goes first: sold, held, blocked. */
export async function subscriptionUnavailable(
  dates: readonly SubscriptionDate[],
  now = new Date(),
): Promise<Record<string, Exclude<SeatStatus, "available">>> {
  const ids = dates.filter((d) => d.status === "scheduled").map((d) => d.performanceId);
  if (ids.length === 0) return {};
  const rows = await db()
    .selectDistinct({ key: seat.seatKey, status: liveStatus(now) })
    .from(performanceSeat)
    .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
    .where(
      and(
        inArray(performanceSeat.performanceId, ids),
        inArray(performanceSeat.status, NOT_FREE_SEAT_STATUSES),
        ne(liveStatus(now), "available"),
      ),
    );
  const result: Record<string, Exclude<SeatStatus, "available">> = {};
  const order = ["blocked", "held", "sold"] as const;
  for (const { key, status } of rows)
    if (status !== "available" && (!result[key] || order.indexOf(status) > order.indexOf(result[key]))) result[key] = status;
  return result;
}

export type OpenSubscription = {
  slug: string;
  name: LocalizedText;
  dates: number;
  firstStartsAt: Date;
  lastStartsAt: Date;
  sale: SubscriptionSale;
};

/** For the front page: what can be ordered now or soon. */
export async function listOpenSubscriptions(now = new Date()): Promise<OpenSubscription[]> {
  const rows = await db().select().from(subscription).where(eq(subscription.status, "published")).orderBy(asc(subscription.createdAt));
  const dates = await subscriptionDates(
    db(),
    rows.map((r) => r.id),
  );
  return rows.flatMap((r) => {
    const own = (dates.get(r.id) ?? []).filter((d) => d.status === "scheduled");
    const sale = subscriptionSale(r, own, now);
    if (sale !== "open" && sale !== "not_started") return [];
    return [{ slug: r.slug, name: r.name, dates: own.length, firstStartsAt: own[0]!.startsAt, lastStartsAt: own.at(-1)!.startsAt, sale }];
  });
}
