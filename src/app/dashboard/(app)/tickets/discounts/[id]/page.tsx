import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/dashboard/page-parts";
import { ROUTES } from "@/core/constants";
import { resolveText } from "@/core/text";
import { requireStaffPage } from "@/modules/auth/session";
import { discountChoices, getDiscount } from "@/modules/discounts";
import { getLocaleSettings } from "@/modules/organization/request";
import { DiscountForm } from "../discount-form";
import { DeleteDiscount } from "./delete-discount";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("discounts"))("title") };
}

export default async function DiscountPage({ params }: PageProps<"/dashboard/tickets/discounts/[id]">) {
  await requireStaffPage("events.manage");
  const id = z.uuid().safeParse((await params).id);
  const discount = id.success ? await getDiscount(id.data) : null;
  if (!discount) notFound();
  const [t, locale, choices, { enabled, fallback, timeZone }] = await Promise.all([
    getTranslations("discounts"),
    getLocale(),
    discountChoices(discount.targets),
    getLocaleSettings(),
  ]);
  const name = resolveText(discount.name, locale, fallback);
  return (
    <div className="space-y-10">
      <div className="space-y-4">
        <Link href={ROUTES.discounts} className="text-sm underline underline-offset-4">
          {t("back")}
        </Link>
        <PageHeader title={name} description={t("usesCount", { count: discount.uses })}>
          <DeleteDiscount id={discount.id} name={name} />
        </PageHeader>
      </div>
      <DiscountForm discount={discount} choices={choices} locales={enabled} defaultLocale={fallback} timeZone={timeZone} />
    </div>
  );
}
