"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { localizedFields, oneOf, submitHandler, useApiAction } from "@/lib/forms";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { MAX_TITLE_LENGTH, ROUTES } from "@/core/constants";
import { Section } from "@/components/dashboard/page-parts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { EVENT_VISIBILITIES, MAX_OFFER_HOURS } from "@/core/events";
import { orderLocales, LOCALE_NAMES, type Locale } from "@/core/locale";
import { MAX_SLUG_LENGTH, SLUG } from "@/core/text";
import { type EventDetail } from "@/modules/events";
import { apiRequest, settle } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { BusyButton } from "@/components/common/busy-button";

/** How long typing has to pause before the address is checked. */
const SLUG_CHECK_DELAY_MS = 350;

/** The web address, checked while typing. Only a hint: saving decides. */
function SlugField({ eventId, current }: { eventId: string; current: string }) {
  const t = useTranslations("events.detail");
  const [slug, setSlug] = useState(current);
  // `available: null`: the check itself failed; then nothing is said.
  const [checked, setChecked] = useState<{ slug: string; available: boolean | null } | null>(null);
  const valid = SLUG.test(slug);
  const checking = valid && slug !== current;

  useEffect(() => {
    if (!checking) return;
    let stale = false;
    const timer = setTimeout(() => {
      void settle(() => apiRequest("GET", "/events/{id}/slug-check", { params: { id: eventId }, query: { slug } })).then((result) => {
        if (!stale) setChecked({ slug, available: result.ok ? result.data.available : null });
      });
    }, SLUG_CHECK_DELAY_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [checking, eventId, slug]);

  const available = checked?.slug === slug ? checked.available : undefined;
  const refused = !valid || (checking && available === false);
  let status = "";
  if (!valid) status = t("slugInvalid");
  else if (checking && available === undefined) status = t("slugChecking");
  else if (checking && available !== null) status = t(available ? "slugAvailable" : "slugTaken");

  return (
    <Field data-invalid={refused || undefined}>
      <FieldLabel htmlFor="slug">{t("slug")}</FieldLabel>
      <div className="flex items-center gap-1">
        <span className="text-sm text-muted-foreground">/e/</span>
        <Input
          id="slug"
          name="slug"
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          required
          maxLength={MAX_SLUG_LENGTH}
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          aria-invalid={refused || undefined}
          aria-describedby="slug-hint slug-status"
          className="max-w-xs font-mono"
        />
      </div>
      <FieldDescription id="slug-hint">{t("slugHint")}</FieldDescription>
      <p id="slug-status" role="status" className={cn("min-h-5 text-sm", refused ? "text-destructive" : "text-muted-foreground")}>
        {status}
      </p>
    </Field>
  );
}

/** Titles, subtitles, slug, season and visibility. Saved together. */
export function EventForm({
  event,
  locales,
  defaultLocale,
  seasons,
}: {
  event: EventDetail;
  locales: readonly Locale[];
  defaultLocale: Locale;
  seasons: { id: string; name: string }[];
}) {
  const t = useTranslations("events.detail");
  const router = useRouter();
  const { run, go, pending, error } = useApiAction({ refresh: false });
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [waitingList, setWaitingList] = useState(event.waitingList);
  useUnsavedGuard(dirty || pending);
  const ordered = orderLocales({ locales, defaultLocale });

  async function onSubmit(form: FormData) {
    setSaved(false);
    // Cleared before sending: what is typed while the answer is on its way is unsaved again.
    setDirty(false);
    const text = (prefix: string) => localizedFields(ordered, (l) => String(form.get(`${prefix}-${l}`) ?? ""));
    const slug = String(form.get("slug") ?? "").trim();
    const seasonId = String(form.get("seasonId") ?? "");
    const ok = await run(() =>
      apiRequest("PATCH", "/events/{id}", {
        params: { id: event.id },
        body: {
          title: text("title"),
          subtitle: text("subtitle"),
          slug,
          seasonId: seasonId || null,
          visibility: oneOf(EVENT_VISIBILITIES, form.get("visibility")),
          preventSingleSeats: form.get("preventSingleSeats") === "on",
          waitingList,
          ...(waitingList && { offerHours: Number(form.get("offerHours")) }),
        },
      }),
    );
    if (!ok) return setDirty(true);
    setSaved(true);
    if (slug !== event.slug) go(ROUTES.eventSettings(slug), "replace");
    else router.refresh();
  }

  return (
    <Section title={t("general")} description={t("generalDescription")}>
      <form onSubmit={submitHandler(onSubmit)} onInput={() => setDirty(true)}>
        <FieldGroup>
          <FieldSet>
            <FieldLegend variant="label">{t("titleLabel")}</FieldLegend>
            {ordered.map((l, i) => (
              <Field key={l} orientation="horizontal">
                <FieldLabel htmlFor={`title-${l}`} className="w-24 shrink-0 font-normal">
                  {LOCALE_NAMES[l]}
                </FieldLabel>
                <Input
                  id={`title-${l}`}
                  name={`title-${l}`}
                  lang={l}
                  defaultValue={event.title[l] ?? ""}
                  required={i === 0}
                  maxLength={MAX_TITLE_LENGTH}
                />
              </Field>
            ))}
          </FieldSet>
          <FieldSet>
            <FieldLegend variant="label">{t("subtitleLabel")}</FieldLegend>
            <FieldDescription>{t("subtitleHint")}</FieldDescription>
            {ordered.map((l) => (
              <Field key={l} orientation="horizontal">
                <FieldLabel htmlFor={`subtitle-${l}`} className="w-24 shrink-0 font-normal">
                  {LOCALE_NAMES[l]}
                </FieldLabel>
                <Input
                  id={`subtitle-${l}`}
                  name={`subtitle-${l}`}
                  lang={l}
                  defaultValue={event.subtitle[l] ?? ""}
                  maxLength={MAX_TITLE_LENGTH}
                />
              </Field>
            ))}
          </FieldSet>
          <SlugField eventId={event.id} current={event.slug} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="seasonId">{t("season")}</FieldLabel>
              <NativeSelect id="seasonId" name="seasonId" defaultValue={event.seasonId ?? ""}>
                <option value="">{t("noSeason")}</option>
                {seasons.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="visibility">{t("visibility")}</FieldLabel>
              <NativeSelect id="visibility" name="visibility" defaultValue={event.visibility}>
                {EVENT_VISIBILITIES.map((v) => (
                  <option key={v} value={v}>
                    {t(`visibilities.${v}`)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </div>
          <Field orientation="horizontal">
            <input
              id="preventSingleSeats"
              name="preventSingleSeats"
              type="checkbox"
              defaultChecked={event.preventSingleSeats}
              className="mt-0.5"
            />
            <div>
              <FieldLabel htmlFor="preventSingleSeats">{t("preventSingleSeats")}</FieldLabel>
              <FieldDescription>{t("preventSingleSeatsHint")}</FieldDescription>
            </div>
          </Field>
          <Field orientation="horizontal">
            <input
              id="waitingList"
              type="checkbox"
              checked={waitingList}
              onChange={(e) => setWaitingList(e.target.checked)}
              className="mt-1 size-4"
            />
            <div>
              <FieldLabel htmlFor="waitingList">{t("waitingList")}</FieldLabel>
              <FieldDescription>{t("waitingListHint")}</FieldDescription>
            </div>
          </Field>
          {waitingList && (
            <Field>
              <FieldLabel htmlFor="offerHours">{t("offerHours")}</FieldLabel>
              <Input
                id="offerHours"
                name="offerHours"
                type="number"
                min={1}
                max={MAX_OFFER_HOURS}
                defaultValue={event.offerHours}
                required
                className="w-28"
              />
              <FieldDescription>{t("offerHoursHint")}</FieldDescription>
            </Field>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {saved && !error && (
            <Alert>
              <AlertDescription>{t("saved")}</AlertDescription>
            </Alert>
          )}
          <div>
            <BusyButton type="submit" pending={pending}>
              {t("save")}
            </BusyButton>
          </div>
        </FieldGroup>
      </form>
    </Section>
  );
}
