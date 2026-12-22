import type { Metadata } from "next";
import { ROUTES } from "@/core/constants";
import { requireSetUp } from "@/app/require-set-up";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { isResetTokenValid } from "@/modules/auth";
import { buttonVariants } from "@/components/ui/button";
import { MessageCard } from "@/components/dashboard/page-parts";
import { ResetPasswordForm } from "@/components/auth/auth-forms";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("resetPassword");
  // The token is in the URL: never send it along to other sites.
  return { title: t("metaTitle"), referrer: "no-referrer" };
}

export default async function ResetPasswordPage({ params }: PageProps<"/dashboard/auth/reset-password/[token]">) {
  await requireSetUp();
  const { token } = await params;
  if (await isResetTokenValid(token)) return <ResetPasswordForm token={token} />;

  const t = await getTranslations("resetPassword");
  return (
    <MessageCard title={t("invalidTitle")} description={t("invalid")}>
      <Link href={ROUTES.forgotPassword} className={buttonVariants({ variant: "outline", size: "sm" })}>
        {t("requestNew")}
      </Link>
    </MessageCard>
  );
}
