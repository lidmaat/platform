import { PageHeader } from "@/components/dashboard/page-parts";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ROUTES } from "@/core/constants";
import { can } from "@/core/security/permissions";
import { FailedMailsAlert } from "@/components/dashboard/failed-mails-alert";
import { requireStaffPage } from "@/modules/auth/session";
import { countFailedConfirmations } from "@/modules/orders";
import { OrderList, readOrderFilters } from "./order-list";

// The orders (design doc 05 §5): find one by number, name or e-mail, or by status.

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("orders");
  return { title: t("metaTitle") };
}

export default async function OrdersPage({ searchParams }: PageProps<"/dashboard/tickets/orders">) {
  const { role } = await requireStaffPage("orders.view");
  const filters = readOrderFilters(await searchParams);
  const [t, failedMails] = await Promise.all([getTranslations("orders"), countFailedConfirmations()]);
  return (
    <div className="space-y-8">
      <PageHeader title={t("title")} description={t("description")} />
      {failedMails > 0 && <FailedMailsAlert count={failedMails} canResend={can(role, "orders.create")} />}
      <OrderList filters={filters} basePath={ROUTES.orders} />
    </div>
  );
}
