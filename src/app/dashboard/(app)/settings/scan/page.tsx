import { redirect } from "next/navigation";
import { ROUTES } from "@/core/constants";
import { requireStaffPage } from "@/modules/auth/session";

// The date to scan for is chosen on the scan page itself ("Andere datum"); this old address leads there.
export default async function ScanSettingsPage() {
  await requireStaffPage("tickets.scan");
  redirect(ROUTES.scan);
}
