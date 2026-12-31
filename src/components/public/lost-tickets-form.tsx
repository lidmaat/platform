"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { BusyButton } from "@/components/common/busy-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/api-client";
import { submitHandler, useProblemText, useSubmit } from "@/lib/forms";

export function LostTicketsForm() {
  const t = useTranslations("public.lostTickets");
  const tCheckout = useTranslations("public.checkout");
  const problemText = useProblemText();
  const { pending, error, submit } = useSubmit();
  const [sentTo, setSentTo] = useState<string | null>(null);

  const onSubmit = (form: FormData) =>
    submit(async () => {
      const email = String(form.get("email") ?? "").trim();
      const result = await apiRequest("POST", "/orders/lost-tickets", { body: { email } });
      if (!result.ok) return problemText(result.problem);
      setSentTo(email);
    });

  return (
    <>
      <p role="status">{sentTo ? t("sent", { email: sentTo }) : t("intro")}</p>
      {/* Stays after sending: the address may have had a typo. */}
      <form onSubmit={submitHandler(onSubmit)} className="space-y-4">
        <Field>
          <FieldLabel htmlFor="email">{tCheckout("email")}</FieldLabel>
          <Input id="email" name="email" type="email" autoComplete="email" maxLength={254} required />
        </Field>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <BusyButton type="submit" className="h-11 px-4 text-base" pending={pending}>
          {t("send")}
        </BusyButton>
      </form>
    </>
  );
}
