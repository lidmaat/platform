import type { MetadataRoute } from "next";
import { ROUTES } from "@/core/constants";
import { env } from "@/env";
import { listPublicEvents } from "@/modules/events";

// Read when it is asked for: at build time there is no database and no address yet.
export const dynamic = "force-dynamic";

/** What search engines may find: the front page and its events. An unlisted event is only for who has the link. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { APP_URL } = env();
  const events = await listPublicEvents();
  return [{ url: `${APP_URL}/` }, ...events.map((e) => ({ url: `${APP_URL}${ROUTES.publicEvent(e.slug)}` }))];
}
