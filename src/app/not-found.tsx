import { CompassIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { PublicShell } from "@/components/public/public-shell";
import { buttonVariants } from "@/components/ui/button";
import { organizationName } from "@/modules/organization";
import { getOrganization } from "@/modules/organization/request";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("notFound");
  const org = await getOrganization();
  return { title: org ? { absolute: `${t("title")} · ${organizationName(org, await getLocale())}` } : t("title") };
}

// An address that leads nowhere, in the visitor's language.
export default async function NotFound() {
  const t = await getTranslations("notFound");
  return (
    <PublicShell>
      <div className="mx-auto max-w-md space-y-4 py-16 text-center">
        <CompassIcon className="mx-auto size-8 text-muted-foreground" aria-hidden />
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        <p className="text-muted-foreground">{t("description")}</p>
        <Link href="/" className={buttonVariants({ className: "h-11 px-4 text-base" })}>
          {t("home")}
        </Link>
      </div>
    </PublicShell>
  );
}
