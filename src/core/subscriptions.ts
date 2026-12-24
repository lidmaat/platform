import { type PerformanceStatus, priceInZone } from "./events";

// A subscription ("abonnement"): the same numbered seat on a fixed list of dates, for one price. On every date it is an
// ordinary order line and ticket, so the hall, the door and the guest list need not know about it.

export const SUBSCRIPTION_STATUSES = ["draft", "published", "closed"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const MIN_SUBSCRIPTION_DATES = 2;
export const MAX_SUBSCRIPTION_DATES = 40;
export const MAX_SUBSCRIPTION_RATES = 20;

/** The price of a seat over its dates, exact to the cent: what does not divide goes on the first ones. */
export function splitOverDates(totalCents: number, dates: number): number[] {
  const share = Math.floor(totalCents / dates);
  return Array.from({ length: dates }, (_, i) => share + (i < totalCents - share * dates ? 1 : 0));
}

/** What a seat in this zone costs until the buyer chooses another rate at checkout: the first one that sells there. */
export function startingPrice(rates: readonly Parameters<typeof priceInZone>[0][], zone: string | null): number | null {
  for (const rate of rates) {
    const price = priceInZone(rate, zone);
    if (price !== "unavailable") return price ?? 0;
  }
  return null;
}

export type SubscriptionSale = "not_started" | "open" | "closed" | "ended";

type Dates = readonly { startsAt: Date; status: PerformanceStatus }[];

/** Once the first date that goes on has started, nobody can join anymore (with a renewal link neither). */
export function subscriptionStarted(dates: Dates, now: Date): boolean {
  const starts = dates.filter((d) => d.status === "scheduled").map((d) => d.startsAt.getTime());
  return starts.length === 0 || Math.min(...starts) <= now.getTime();
}

/** Where a published or closed subscription stands for buyers. */
export function subscriptionSale(
  s: { status: SubscriptionStatus; salesStartAt: Date | null; salesEndAt: Date | null },
  dates: Dates,
  now: Date,
): SubscriptionSale {
  if (subscriptionStarted(dates, now)) return "ended";
  if (s.status !== "published" || (s.salesEndAt && s.salesEndAt <= now)) return "closed";
  return s.salesStartAt && s.salesStartAt > now ? "not_started" : "open";
}

const RENEWAL_BLOCK = "renewal:";

/** The block reason of a seat kept for whoever had it last season, with the id of their renewal. */
export const renewalBlock = (renewalId: string): string => RENEWAL_BLOCK + renewalId;
export const isRenewalBlock = (reason: string | null | undefined): boolean => !!reason?.startsWith(RENEWAL_BLOCK);
