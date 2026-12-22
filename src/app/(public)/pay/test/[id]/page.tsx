import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getTranslations } from "next-intl/server";
import { TestPayScreen } from "@/components/public/test-pay-screen";
import { findTestPayment } from "@/modules/payments";

// The test provider's payment screen: stands in for the banking app while developing. It does not
// exist in production (`findTestPayment` finds nothing there).
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function TestPaymentPage({ params }: PageProps<"/pay/test/[id]">) {
  await connection();
  const { id } = await params;
  const found = await findTestPayment(id);
  if (!found) notFound();
  const [t, format] = await Promise.all([getTranslations("testPayment"), getFormatter()]);
  return (
    <div className="max-w-md space-y-4">
      <h1 className="text-3xl font-bold text-brand-dark">{t("title")}</h1>
      <p className="text-muted-foreground">{t("intro")}</p>
      <p className="text-lg">
        {t("order", { number: found.orderNumber })} · {format.number(found.amountCents / 100, { style: "currency", currency: "EUR" })}
      </p>
      {found.status === "pending" ? (
        <TestPayScreen providerPaymentId={id} returnUrl={found.returnUrl} />
      ) : (
        <p>{t("done", { status: found.status })}</p>
      )}
    </div>
  );
}
