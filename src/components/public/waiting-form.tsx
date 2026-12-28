"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/core/locale";
import { type LocalizedText, resolveText } from "@/core/text";
import { apiRequest } from "@/lib/api-client";
import { submitHandler, useProblemText, useSubmit } from "@/lib/forms";

/** Joining the waiting list of a sold-out date: who, and how many places (without numbered seats: of which ticket types). */
export function WaitingForm({
  eventSlug,
  performanceSlug,
  ticketTypes,
  ticketLimit,
  fallback,
}: {
  eventSlug: string;
  performanceSlug: string;
  /** Null: numbered seats, for which the ticket types are chosen at the checkout. */
  ticketTypes: { id: string; name: LocalizedText; persons: number; maxPerOrder: number | null }[] | null;
  ticketLimit: number;
  fallback: Locale;
}) {
  const t = useTranslations("public.waiting");
  const tCheckout = useTranslations("public.checkout");
  const tPublic = useTranslations("public");
  const localeName = useLocale();
  const locale = isLocale(localeName) ? localeName : DEFAULT_LOCALE;
  const problemText = useProblemText();
  const { pending, error, submit } = useSubmit();
  const [joined, setJoined] = useState<string | null>(null);

  const onSubmit = (form: FormData) =>
    submit(async () => {
      const text = (key: string) => String(form.get(key) ?? "").trim();
      const email = text("email");
      const result = await apiRequest("POST", "/waiting-list", {
        body: {
          ...{ eventSlug, performanceSlug, locale, email, firstName: text("firstName"), lastName: text("lastName") },
          ...(ticketTypes
            ? { tickets: ticketTypes.map((type) => ({ ticketTypeId: type.id, quantity: Number(text(`n-${type.id}`)) || 0 })) }
            : { quantity: Number(text("quantity")) }),
        },
      });
      if (!result.ok) return problemText(result.problem);
      setJoined(email);
    });

  const number = (name: string, label: string, max: number, min: number, value: number) => (
    <Field key={name} orientation="horizontal">
      <FieldLabel htmlFor={name}>{label}</FieldLabel>
      <Input id={name} name={name} type="number" min={min} max={max} defaultValue={value} required className="w-20" />
    </Field>
  );

  return (
    <section aria-labelledby="waiting" className="max-w-xl space-y-4 rounded-xl border bg-card p-4">
      <h2 id="waiting" className="text-xl font-semibold">
        {t("title")}
      </h2>
      <p role="status">{joined ? t("joined", { email: joined }) : t("intro")}</p>
      {!joined && (
        <form onSubmit={submitHandler(onSubmit)} className="space-y-4">
          {ticketTypes
            ? ticketTypes.map((type, i) =>
                number(
                  `n-${type.id}`,
                  tPublic("places.quantity", {
                    ticket: [
                      resolveText(type.name, locale, fallback),
                      type.persons > 1 && `(${tPublic("persons", { count: type.persons })})`,
                    ]
                      .filter(Boolean)
                      .join(" "),
                  }),
                  Math.min(type.maxPerOrder ?? ticketLimit, ticketLimit),
                  0,
                  i === 0 ? 1 : 0,
                ),
              )
            : number("quantity", t("quantity"), ticketLimit, 1, 1)}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="firstName">{tCheckout("firstName")}</FieldLabel>
              <Input id="firstName" name="firstName" autoComplete="given-name" maxLength={80} required />
            </Field>
            <Field>
              <FieldLabel htmlFor="lastName">{tCheckout("lastName")}</FieldLabel>
              <Input id="lastName" name="lastName" autoComplete="family-name" maxLength={80} required />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="email">{tCheckout("email")}</FieldLabel>
            <Input id="email" name="email" type="email" autoComplete="email" maxLength={254} required />
            <FieldDescription>{t("privacy")}</FieldDescription>
          </Field>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Button type="submit" className="h-11 px-4 text-base" disabled={pending} aria-busy={pending}>
            {t("join")}
          </Button>
        </form>
      )}
    </section>
  );
}
