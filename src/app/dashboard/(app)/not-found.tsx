import { CompassIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/core/constants";

// A dashboard page that does not exist, or one you may not see (requireStaffPage): one and the same page, inside the
// frame, so nobody can find out which pages there are (design doc 14 §4, V5). The text fits both cases, so it gives
// nothing away.
export default async function DashboardNotFound() {
  const t = await getTranslations("notFound");
  return (
    <div className="mx-auto max-w-md space-y-4 py-16 text-center">
      <CompassIcon className="mx-auto size-8 text-muted-foreground" aria-hidden />
      <h1 className="text-xl font-semibold">{t("title")}</h1>
      <p className="text-muted-foreground">{t("dashboardDescription")}</p>
      <Button nativeButton={false} render={<Link href={ROUTES.dashboard} />}>
        {t("home")}
      </Button>
    </div>
  );
}
