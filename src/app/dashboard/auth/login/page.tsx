import type { Metadata } from "next";
import { ROUTES } from "@/core/constants";
import { requireSetUp } from "@/app/require-set-up";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { getSession } from "@/modules/auth/session";
import { LoginForm } from "@/components/auth/auth-forms";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("login");
  return { title: t("metaTitle") };
}

export default async function LoginPage({ searchParams }: PageProps<"/dashboard/auth/login">) {
  const session = await getSession();
  await requireSetUp();
  if (session) redirect(ROUTES.dashboard);
  // ?reset=done: back from the reset page. ?sso=failed: "Open beheer" in the Lidmaat dashboard was refused (src/modules/auth/sso.ts);
  // ?step=code: it was right, and the account has two-step verification.
  const { reset, sso, step } = await searchParams;
  return <LoginForm passwordChanged={reset === "done"} ssoFailed={sso === "failed"} startWithCode={step === "code"} />;
}
