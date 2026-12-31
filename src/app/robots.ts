import type { MetadataRoute } from "next";
import { env } from "@/env";

// The address is only known when the app runs.
export const dynamic = "force-dynamic";

/** Tells search engines where the sitemap is. Pages they may not list say so themselves (`robots` in their metadata). */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/" }, sitemap: `${env().APP_URL}/sitemap.xml` };
}
