import { getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { type OrderStatus } from "@/core/orders";

const VARIANT = { pending_payment: "secondary", confirmed: "default", expired: "outline", cancelled: "outline", cart: "outline" } as const;

/** An order's status in words. */
export async function StatusBadge({ status }: { status: OrderStatus }) {
  const t = await getTranslations("orders.status");
  return <Badge variant={VARIANT[status]}>{t(status)}</Badge>;
}
