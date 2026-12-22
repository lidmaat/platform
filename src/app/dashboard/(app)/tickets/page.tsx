import { redirect } from "next/navigation";
import { ROUTES } from "@/core/constants";
import { requireStaffPage } from "@/modules/auth/session";

// The Tickets category opens on its events.
export default async function TicketsPage() {
  await requireStaffPage("orders.view");
  redirect(ROUTES.events);
}
