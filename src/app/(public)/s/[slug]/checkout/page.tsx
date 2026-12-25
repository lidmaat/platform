import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { CheckoutForm } from "@/components/public/checkout-form";
import { getBuyerLinks, getLocaleSettings } from "@/modules/organization/request";
import { findSubscriptionPage } from "@/modules/subscriptions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("public.checkout");
  return { title: t("metaTitle"), robots: { index: false } };
}

// Also before and after the sale: who renews with their own link orders here too. The API decides what the basket may do.
export default async function SubscriptionCheckoutPage({ params }: PageProps<"/s/[slug]/checkout">) {
  const { slug } = await params;
  await connection();
  const page = await findSubscriptionPage(slug);
  if (!page) notFound();
  const [t, { fallback, timeZone }, links] = await Promise.all([getTranslations("public.checkout"), getLocaleSettings(), getBuyerLinks()]);
  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-bold text-brand-dark">{t("title")}</h1>
      <CheckoutForm subscription slug={page.slug} ticketTypes={page.rates} fallback={fallback} timeZone={timeZone} links={links} />
    </div>
  );
}
