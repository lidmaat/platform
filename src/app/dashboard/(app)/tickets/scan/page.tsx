import { PageHeader } from "@/components/dashboard/page-parts";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import { parseScanSettings, SCAN_SETTINGS_COOKIE } from "@/core/scan-settings";
import { listScannablePerformances } from "@/modules/orders";
import { requireStaffPage } from "@/modules/auth/session";
import { ScanClient } from "@/components/dashboard/scan/scan-client";

// The scan page (design doc 12 M5.3): scan tickets at the door. Which performance is scanned for is chosen
// here ("Other date") and kept in a cookie on this device; without a choice the
// page picks the running or next upcoming performance itself.

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("scan");
  return { title: t("metaTitle") };
}

export default async function ScanPage() {
  await requireStaffPage("tickets.scan");
  const [performances, cookieStore, t] = await Promise.all([listScannablePerformances(), cookies(), getTranslations("scan")]);
  const saved = parseScanSettings(cookieStore.get(SCAN_SETTINGS_COOKIE)?.value);
  const initialPerformanceId = saved && performances.some((p) => p.id === saved.performanceId) ? saved.performanceId : null;
  return (
    <div className="space-y-4">
      <PageHeader title={t("title")} description={t("description")} />
      <ScanClient performances={performances} initialPerformanceId={initialPerformanceId} />
    </div>
  );
}
