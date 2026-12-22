import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";
import { ROUTES } from "@/core/constants";
import { findEventBySlug } from "@/modules/events";

// The event (and one date of it) for the admin pages under /dashboard/tickets/events/<slug>: read once per request, however many
// layouts, pages and titles ask for it.

const load = cache(findEventBySlug);

/** The event, or the 404 page; an earlier slug goes to the current address. */
export async function loadEvent(slug: string) {
  const found = await load(slug);
  if (!found) notFound();
  if ("redirect" in found) permanentRedirect(ROUTES.event(found.redirect));
  return found;
}

/** The event and its performance on this date (its slug, e.g. 2027-03-14-2000), or the 404 page. */
export async function loadDate(slug: string, date: string) {
  const event = await loadEvent(slug);
  const performance = event.performances.find((p) => p.slug === date);
  if (!performance) notFound();
  return { event, performance };
}

/** For a page title: the event without redirecting or failing (the page itself does that). */
export async function peekEvent(slug: string) {
  const found = await load(slug);
  return found && "id" in found ? found : null;
}
