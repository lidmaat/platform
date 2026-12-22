import { ROUTES } from "./constants";

/**
 * Where "order tickets" of an event leads: straight to the performance when there is only one
 * to order (design doc 05 §3: with one date the calendar is skipped), else to the calendar.
 */
export function orderHref(eventSlug: string, performances: readonly { slug: string; sale: string }[]): string {
  const open = performances.filter((p) => p.sale === "open");
  return open.length === 1 ? ROUTES.publicPerformance(eventSlug, open[0]!.slug) : ROUTES.publicCalendar(eventSlug);
}
