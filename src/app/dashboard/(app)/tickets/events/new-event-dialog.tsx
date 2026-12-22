"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { submitHandler, useApiAction } from "@/lib/forms";
import { PlusIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { MAX_TITLE_LENGTH, ROUTES } from "@/core/constants";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LOCALE_NAMES } from "@/core/locale";
import type { Locale } from "@/core/locale";
import { apiRequest } from "@/lib/api-client";

/** Only a title (default language) and a season: the rest is filled in on the event page. */
export function NewEventDialog({
  defaultLocale,
  seasons,
  suggestedSeasonId,
}: {
  defaultLocale: Locale;
  seasons: { id: string; name: string }[];
  suggestedSeasonId: string | null;
}) {
  const t = useTranslations("events.new");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { run, pending, error, clearError } = useApiAction({ refresh: false });

  async function onSubmit(form: FormData) {
    const seasonId = String(form.get("seasonId") ?? "");
    let slug = "";
    const ok = await run(async () => {
      const result = await apiRequest("POST", "/events", {
        body: {
          title: { [defaultLocale]: String(form.get("title") ?? "") },
          seasonId: seasonId || null,
        },
      });
      if (result.ok) slug = result.data.slug;
      return result;
    });
    if (ok) router.push(ROUTES.eventSettings(slug));
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) clearError();
      }}
    >
      <DialogTrigger
        render={
          <Button>
            <PlusIcon />
            {t("open")}
          </Button>
        }
      />
      <DialogContent>
        <form onSubmit={submitHandler(onSubmit)} className="grid gap-6">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="new-event-title">{t("name", { language: LOCALE_NAMES[defaultLocale] })}</FieldLabel>
              <Input
                id="new-event-title"
                name="title"
                lang={defaultLocale}
                placeholder={t("namePlaceholder")}
                required
                maxLength={MAX_TITLE_LENGTH}
                autoFocus
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="new-event-season">{t("season")}</FieldLabel>
              <NativeSelect id="new-event-season" name="seasonId" defaultValue={suggestedSeasonId ?? ""}>
                <option value="">{t("noSeason")}</option>
                {seasons.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
              <FieldDescription>{t("seasonHint")}</FieldDescription>
            </Field>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </FieldGroup>
          <DialogFooter>
            <Button type="submit" disabled={pending}>
              {t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
