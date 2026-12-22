import { notFound } from "next/navigation";
import { requireUserPage } from "@/modules/auth/session";

// Every path under /dashboard that is no page: the same not-found (./not-found.tsx, inside the frame) as a page you may
// not see. Both stream like any dashboard page (status 200, noindex), so neither tells whether a page exists
// (design doc 14 §4, V5). Without a session the proxy has already sent the visitor to the login.
export default async function MissingPage() {
  await requireUserPage();
  notFound();
}
