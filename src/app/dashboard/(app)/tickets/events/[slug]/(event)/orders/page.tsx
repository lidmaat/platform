import { type Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ROUTES } from "@/core/constants";
import { requireStaffPage } from "@/modules/auth/session";
import { OrderList, readOrderFilters } from "../../../../orders/order-list";
import { loadEvent } from "../../load";

// The orders of one event, with the same filters as the orders page.

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("orders"))("metaTitle") };
}

export default async function EventOrdersPage({ params, searchParams }: PageProps<"/dashboard/tickets/events/[slug]/orders">) {
  await requireStaffPage("orders.view");
  const found = await loadEvent((await params).slug);
  return <OrderList filters={readOrderFilters(await searchParams)} basePath={ROUTES.eventOrders(found.slug)} eventId={found.id} />;
}
