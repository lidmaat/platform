"use client";

import { RotateCcwIcon, TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

/**
 * What a page that failed shows (database away, a bug), instead of Next.js' bare error page.
 * In production `error.digest` is the only detail: it matches the server log.
 */
export function ErrorView({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations("errorPage");
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;

  return (
    <div role="alert" className="mx-auto max-w-md space-y-4 py-12 text-center">
      <TriangleAlertIcon className="mx-auto size-8 text-destructive" aria-hidden />
      <h1 className="text-xl font-semibold">{t("title")}</h1>
      <p className="text-muted-foreground">{t("description")}</p>
      <Button onClick={() => retry()}>
        <RotateCcwIcon />
        {t("retry")}
      </Button>
      {digest && <p className="text-xs text-muted-foreground">{t("reference", { digest })}</p>}
    </div>
  );
}
