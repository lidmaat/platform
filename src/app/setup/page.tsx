import { listProviders } from "@/modules/payments";
import { env } from "@/env";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ROUTES } from "@/core/constants";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { LidmaatLogo } from "@/components/brand/brand";
import { LocaleSwitcher } from "@/components/common/locale-switcher";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LIDMAAT_ICONS } from "@/modules/organization/request";
import { isSetUp, setupCodeSource } from "@/modules/setup";
import { SetupForm } from "./setup-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("setup");
  return { title: t("metaTitle"), icons: LIDMAAT_ICONS };
}

export default async function SetupPage() {
  await connection();
  if (await isSetUp()) redirect(ROUTES.login);
  const source = await setupCodeSource();
  const t = await getTranslations("setup");
  const providers = await listProviders();
  // Production has no test/live choice: it is live (as in Settings, Payments).
  const production = env().NODE_ENV === "production";

  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-3 p-4">
      <LidmaatLogo size="lg" className="pb-3" />
      <Card className="w-full max-w-lg">
        <CardHeader>
          <CardTitle>
            <h1>{t("title")}</h1>
          </CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </CardHeader>
        <CardContent>
          {source ? (
            <SetupForm codeSource={source} providers={providers} production={production} />
          ) : (
            <Alert variant="destructive">
              <AlertTitle>{t("noCodeTitle")}</AlertTitle>
              <AlertDescription>{t("noCodeDescription")}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>
      <div className="flex w-full max-w-lg justify-end">
        <LocaleSwitcher />
      </div>
    </main>
  );
}
