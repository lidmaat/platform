import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { env } from "@/env";
import { requireStaffPage } from "@/modules/auth/session";
import { listProviders } from "@/modules/payments";
import { PaymentsForm } from "../payments-form";

// How buyers pay: the payment providers the organization connects (design doc 02 §2.10).

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("settingsTabs"))("payments") };
}

export default async function PaymentSettingsPage() {
  await requireStaffPage("settings.manage");
  const providers = await listProviders();
  // In production there is no test/live choice to show: production is live. Only development may pick both.
  const production = env().NODE_ENV === "production";
  return (
    <div className="max-w-2xl">
      <PaymentsForm providers={providers} production={production} />
    </div>
  );
}
