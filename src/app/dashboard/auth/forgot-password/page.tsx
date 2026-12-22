import type { Metadata } from "next";
import { ROUTES } from "@/core/constants";
import { requireSetUp } from "@/app/require-set-up";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { getSession } from "@/modules/auth/session";
import { ForgotPasswordForm } from "@/components/auth/auth-forms";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("forgotPassword");
  return { title: t("metaTitle") };
}

export default async function ForgotPasswordPage() {
  await requireSetUp();
  if (await getSession()) redirect(ROUTES.dashboard);
  return <ForgotPasswordForm />;
}
