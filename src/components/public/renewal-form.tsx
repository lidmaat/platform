"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/core/constants";
import { apiRequest } from "@/lib/api-client";
import { LEAVING, submitHandler, useProblemText, useSubmit } from "@/lib/forms";

/** Which of last season's seats the subscriber keeps: they go in the basket, and on to the ordinary checkout. */
export function RenewalForm({
  slug,
  token,
  seats,
}: {
  slug: string;
  token: string;
  seats: { key: string; name: string; price: string }[];
}) {
  const t = useTranslations("public.renewal");
  const router = useRouter();
  const problemText = useProblemText();
  const { pending, error, submit } = useSubmit();

  const onSubmit = (form: FormData) =>
    submit(async () => {
      const seatKeys = form.getAll("seat").map(String);
      if (seatKeys.length === 0) return t("chooseOne");
      const result = await apiRequest("PUT", "/cart/subscription", { body: { slug, seatKeys, renewalToken: token } });
      if (!result.ok) return problemText(result.problem);
      router.push(ROUTES.publicSubscriptionCheckout(slug));
      return LEAVING;
    });

  return (
    <form onSubmit={submitHandler(onSubmit)} className="max-w-xl space-y-4 rounded-xl border bg-card p-4">
      <fieldset className="space-y-2">
        <legend className="mb-2 font-semibold">{t("seats")}</legend>
        {seats.map((s) => (
          <label key={s.key} className="flex items-center gap-3">
            <input type="checkbox" name="seat" value={s.key} defaultChecked className="size-4" />
            <span className="flex-1">{s.name}</span>
            <span className="tabular-nums">{s.price}</span>
          </label>
        ))}
      </fieldset>
      <p className="text-sm text-muted-foreground">{t("hint")}</p>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button type="submit" className="h-11 px-4 text-base" disabled={pending} aria-busy={pending}>
        {t("submit")}
      </Button>
    </form>
  );
}
