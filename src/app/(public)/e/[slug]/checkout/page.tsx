import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { CheckoutForm } from "@/components/public/checkout-form";
import { ROUTES } from "@/core/constants";
import { findCheckoutPage, type CheckoutPage } from "@/modules/events";
import { getBuyerLinks, getLocaleSettings } from "@/modules/organization/request";

async function load(slug: string): Promise<CheckoutPage> {
  await connection();
  const found = await findCheckoutPage(slug);
  if (!found) notFound();
  // An event slug the organization changed: the old link keeps working.
  if ("redirect" in found) permanentRedirect(ROUTES.publicCheckout(found.redirect));
  return found;
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("public.checkout");
  // Nobody needs to find this page through a search engine.
  return { title: t("metaTitle"), robots: { index: false } };
}

export default async function CheckoutPage({ params }: PageProps<"/e/[slug]/checkout">) {
  const { slug } = await params;
  const page = await load(slug);
  const [t, { fallback, timeZone }, links] = await Promise.all([getTranslations("public.checkout"), getLocaleSettings(), getBuyerLinks()]);
  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-bold text-brand-dark">{t("title")}</h1>
      <CheckoutForm
        slug={page.event.slug}
        ticketTypes={page.ticketTypes}
        extras={page.extras}
        fallback={fallback}
        timeZone={timeZone}
        links={links}
      />
    </div>
  );
}
