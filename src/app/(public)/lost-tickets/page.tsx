import type { Metadata } from "next";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { LostTicketsForm } from "@/components/public/lost-tickets-form";

// Asking for the tickets again when the mail with the link is lost.

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("public.lostTickets");
  return { title: t("title") };
}

export default async function LostTicketsPage() {
  await connection();
  const t = await getTranslations("public.lostTickets");
  return (
    <div className="max-w-xl space-y-6">
      <h1 className="text-3xl font-bold text-brand-dark">{t("title")}</h1>
      <LostTicketsForm />
    </div>
  );
}
