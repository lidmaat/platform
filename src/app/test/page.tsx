import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { env } from "@/env";
import { LiveSeats } from "./live-seats";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("realtimeTest");
  return { title: t("title") };
}

// Trial of live updates over Server-Sent Events (M2, design doc 02 §2.5): open this page in two
// windows and take a seat in one. Not in production.
export default async function RealtimeTestPage() {
  await connection();
  if (env().NODE_ENV === "production") notFound();
  const t = await getTranslations("realtimeTest");
  return (
    <main className="mx-auto w-full max-w-2xl space-y-6 p-4 sm:p-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-muted-foreground">{t("description")}</p>
      </div>
      <LiveSeats />
    </main>
  );
}
