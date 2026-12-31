// What a buyer is told about a performance (design doc 05 §5, "fair availability"): sold out is
// plainly sold out, and when only seats in other people's baskets are left, we say so instead
// of "sold out" (they may come back) or "available" (false hope).

/** Share of places left under which a performance is "almost sold out". */
const FEW_LEFT_SHARE = 0.1;

export const AVAILABILITIES = ["available", "few_left", "all_held", "sold_out"] as const;
export type Availability = (typeof AVAILABILITIES)[number];

/** Places of a performance: `free` can be taken now, `held` are in a basket, the rest is sold or blocked. Unlimited places: `total` and `free` are Infinity. */
export type PlaceCounts = { total: number; free: number; held: number };

/** Blocked places count in `total` only when the caller leaves them out: they are never for sale. */
export function availabilityOf({ total, free, held }: PlaceCounts): Availability {
  if (free > 0) return total > 0 && free / total < FEW_LEFT_SHARE ? "few_left" : "available";
  return held > 0 ? "all_held" : "sold_out";
}

/** Whether a buyer can start an order for a performance in this state. */
export const canOrder = (a: Availability): boolean => a === "available" || a === "few_left";

export type PerformanceSale = "open" | "not_started" | "ended" | "cancelled" | "closed";

/** When the sale of a performance starts: its own start wins over the event's; null = at once. */
export const salesStart = (p: { salesStartAt: Date | null }, event: { salesStartAt: Date | null }): Date | null =>
  p.salesStartAt ?? event.salesStartAt;

/**
 * Where a performance stands for buyers. `closed` = the organization stopped the sales
 * (event status), `ended` = it has started and no ticket type is sold after the start (`salesUntil`, see `soldUntil`), `not_started` = before
 * the start of the sales window (event or performance `salesStartAt`).
 */
export function performanceSale(
  p: { status: "scheduled" | "cancelled"; startsAt: Date; salesUntil?: Date; salesStartAt: Date | null; salesEndAt: Date | null },
  event: { status: "published" | "closed"; salesStartAt: Date | null; salesEndAt: Date | null },
  now: Date,
): PerformanceSale {
  if (p.status === "cancelled") return "cancelled";
  if ((p.salesUntil ?? p.startsAt) <= now) return "ended";
  if (event.status === "closed") return "closed";
  const start = salesStart(p, event);
  const end = p.salesEndAt ?? event.salesEndAt;
  if (start && start > now) return "not_started";
  if (end && end <= now) return "closed";
  return "open";
}
