"use client";

import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { ConfirmDialog, DataTable, EmptyState, FormDialog, IconButton, type Run, useConfirm } from "@/components/dashboard/crud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MAX_TITLE_LENGTH } from "@/core/constants";
import { resolveText } from "@/core/text";
import { DAY_RANGE } from "@/core/time";
import { orderLocales, LOCALE_NAMES, type Locale } from "@/core/locale";
import { apiRequest } from "@/lib/api-client";
import { errorId, invalidProps, localizedFields } from "@/lib/forms";
import type { Season } from "@/modules/seasons";

// Season days are calendar days, not instants: format them as such (UTC midnight, UTC).
const asDay = (day: string) => new Date(`${day}T00:00:00Z`);

type Languages = { locales: readonly Locale[]; defaultLocale: Locale };

/** The form field each error belongs to. The overlap is about the whole period: shown at its start. */
const errorFields = (ordered: Locale[]) => ({
  season_overlap: "startsOn",
  season_dates: "endsOn",
  startsOn: "startsOn",
  endsOn: "endsOn",
  ...Object.fromEntries(ordered.map((l) => [`name.${l}`, `name-${l}`])),
});

/** Saves the form as a new season, or as changes to `season`. */
function save(season: Season | undefined, ordered: Locale[], form: FormData, run: Run) {
  const body = {
    name: localizedFields(ordered, (l) => String(form.get(`name-${l}`) ?? "")),
    startsOn: String(form.get("startsOn")),
    endsOn: String(form.get("endsOn")),
  };
  return run(() =>
    season ? apiRequest("PATCH", "/seasons/{id}", { params: { id: season.id }, body }) : apiRequest("POST", "/seasons", { body }),
  );
}

/** The fields of a season; `season` fills them in when editing. The name is required in the default language. */
function SeasonFields({ season, ordered, errorFor }: { season?: Season; ordered: Locale[]; errorFor: (field: string) => string | null }) {
  const t = useTranslations("seasons.form");
  const id = (field: string) => `season-${season?.id ?? "new"}-${field}`;
  const invalid = (field: string) => invalidProps(id(field), errorFor(field));
  const fieldError = (field: string) => <FieldError id={errorId(id(field))}>{errorFor(field)}</FieldError>;

  return (
    <FieldGroup>
      {ordered.map((locale, i) => (
        <Field key={locale} data-invalid={!!errorFor(`name-${locale}`) || undefined}>
          <FieldLabel htmlFor={id(`name-${locale}`)}>
            {t("name", { language: LOCALE_NAMES[locale] })}
            {i > 0 && <span className="font-normal text-muted-foreground"> ({t("optional")})</span>}
          </FieldLabel>
          <Input
            id={id(`name-${locale}`)}
            name={`name-${locale}`}
            lang={locale}
            defaultValue={season?.name[locale] ?? ""}
            placeholder={i === 0 ? t("namePlaceholder") : undefined}
            required={i === 0}
            maxLength={MAX_TITLE_LENGTH}
            autoFocus={i === 0}
            {...invalid(`name-${locale}`)}
          />
          {fieldError(`name-${locale}`)}
        </Field>
      ))}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={!!errorFor("startsOn") || undefined}>
          <FieldLabel htmlFor={id("startsOn")}>{t("startsOn")}</FieldLabel>
          <Input
            id={id("startsOn")}
            name="startsOn"
            type="date"
            {...DAY_RANGE}
            defaultValue={season?.startsOn}
            required
            {...invalid("startsOn")}
          />
        </Field>
        <Field data-invalid={!!errorFor("endsOn") || undefined}>
          <FieldLabel htmlFor={id("endsOn")}>{t("endsOn")}</FieldLabel>
          <Input id={id("endsOn")} name="endsOn" type="date" {...DAY_RANGE} defaultValue={season?.endsOn} required {...invalid("endsOn")} />
        </Field>
      </div>
      {fieldError("startsOn")}
      {fieldError("endsOn")}
    </FieldGroup>
  );
}

/** The "add a season" button of the page header, with its dialog. */
export function AddSeason(languages: Languages) {
  const t = useTranslations("seasons");
  const ordered = orderLocales(languages);
  return (
    <FormDialog
      trigger={
        <Button>
          <PlusIcon />
          {t("add")}
        </Button>
      }
      title={t("form.createTitle")}
      description={t("form.description")}
      submitLabel={t("form.save")}
      fields={errorFields(ordered)}
      onSubmit={(form, run) => save(undefined, ordered, form, run)}
    >
      {({ errorFor }) => <SeasonFields ordered={ordered} errorFor={errorFor} />}
    </FormDialog>
  );
}

export function SeasonList({
  seasons,
  today,
  locale,
  locales,
  defaultLocale,
}: {
  seasons: Season[];
  /** YYYY-MM-DD in the organization's time zone. */
  today: string;
  locale: Locale;
} & Languages) {
  const t = useTranslations("seasons");
  const format = useFormatter();
  const formatDay = (day: string) => format.dateTime(asDay(day), { dateStyle: "medium", timeZone: "UTC" });
  const ordered = orderLocales({ locales, defaultLocale });
  const name = (s: Season) => resolveText(s.name, locale, defaultLocale);
  const remove = useConfirm((season: Season) => apiRequest("DELETE", "/seasons/{id}", { params: { id: season.id } }));
  // The season stays set while the dialog closes, so its fields do not empty out on the way.
  const [editing, setEditing] = useState<Season>();
  const [editOpen, setEditOpen] = useState(false);
  const focusAfterDelete = useRef<HTMLDivElement>(null);

  return (
    <div ref={focusAfterDelete} tabIndex={-1} className="outline-none">
      <DataTable
        rows={seasons}
        rowKey={(season) => season.id}
        caption={t("title")}
        empty={<EmptyState text={t("empty")} />}
        columns={[
          {
            head: t("name"),
            cell: (season) => (
              <>
                {name(season)}
                {season.startsOn <= today && today <= season.endsOn && <Badge className="ml-2">{t("current")}</Badge>}
              </>
            ),
          },
          {
            head: t("period"),
            className: "tabular-nums",
            // Two plain dates, not dateTimeRange: the range's collapsed form differs between the server's and the browser's ICU, which broke hydration.
            cell: (season) => `${formatDay(season.startsOn)} – ${formatDay(season.endsOn)}`,
          },
          {
            head: <span className="sr-only">{t("edit")}</span>,
            className: "w-24 text-right",
            cell: (season) => (
              <div className="flex justify-end gap-1">
                <IconButton
                  icon={<PencilIcon />}
                  label={t("edit")}
                  subject={name(season)}
                  onClick={() => {
                    setEditing(season);
                    setEditOpen(true);
                  }}
                />
                <IconButton icon={<Trash2Icon />} label={t("delete")} subject={name(season)} onClick={() => remove.ask(season)} />
              </div>
            ),
          },
        ]}
      />

      <FormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        title={t("form.editTitle")}
        description={t("form.description")}
        submitLabel={t("form.save")}
        fields={errorFields(ordered)}
        onSubmit={(form, run) => save(editing, ordered, form, run)}
      >
        {({ errorFor }) => <SeasonFields season={editing} ordered={ordered} errorFor={errorFor} />}
      </FormDialog>

      <ConfirmDialog
        {...remove.props}
        title={t("deleteTitle", { name: remove.target ? name(remove.target) : "" })}
        description={t("deleteDescription")}
        confirmLabel={t("delete")}
        returnFocus={focusAfterDelete}
      />
    </div>
  );
}
