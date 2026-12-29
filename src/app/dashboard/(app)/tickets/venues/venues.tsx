"use client";

import { ArchiveIcon, ArchiveRestoreIcon, ExternalLinkIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRef, useState } from "react";
import { ConfirmDialog, DataTable, EmptyState, FormDialog, IconButton, type Run, useConfirm } from "@/components/dashboard/crud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { ADDRESS_COUNTRIES, DEFAULT_COUNTRY, formatAddress, routeUrl } from "@/core/address";
import { ADDRESS_LIMITS, MAX_NAME_LENGTH, MAX_NOTES_LENGTH, ROUTES } from "@/core/constants";
import { apiRequest } from "@/lib/api-client";
import { tableLink } from "@/lib/utils";
import { errorId, invalidProps, useApiAction } from "@/lib/forms";
import type { Venue } from "@/modules/venues";
import { BusyButton } from "@/components/common/busy-button";

/** The field each error belongs to (the keys of `id()` below), with the body fields of the API. */
const ERROR_FIELDS = {
  venue_name_taken: "name",
  name: "name",
  "address.street": "street",
  "address.postalCode": "postalCode",
  "address.city": "city",
  "address.country": "country",
  defaultCapacity: "defaultCapacity",
  notes: "notes",
};

/** Saves the form as a new venue, or as changes to `venue`. */
function save(venue: Venue | undefined, form: FormData, run: Run) {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const street = text("street");
  const postalCode = text("postalCode");
  const city = text("city");
  const capacity = text("defaultCapacity");
  const body = {
    name: text("name"),
    // No address at all when every field is empty.
    address: street || postalCode || city ? { street, postalCode, city, country: text("country") } : null,
    defaultCapacity: capacity ? Number(capacity) : null,
    notes: text("notes") || null,
  };
  return run(() =>
    venue ? apiRequest("PATCH", "/venues/{id}", { params: { id: venue.id }, body }) : apiRequest("POST", "/venues", { body }),
  );
}

/** The fields of a venue; `venue` fills them in when editing. */
function VenueFields({ venue, errorFor }: { venue?: Venue; errorFor: (field: string) => string | null }) {
  const t = useTranslations("venues.form");
  const countries = useTranslations("settings.general.countries");
  const id = (field: string) => `venue-${venue?.id ?? "new"}-${field}`;
  const invalid = (field: string) => invalidProps(id(field), errorFor(field));
  const fieldError = (field: string) => <FieldError id={errorId(id(field))}>{errorFor(field)}</FieldError>;

  return (
    <FieldGroup>
      <Field data-invalid={!!errorFor("name") || undefined}>
        <FieldLabel htmlFor={id("name")}>{t("name")}</FieldLabel>
        <Input
          id={id("name")}
          name="name"
          defaultValue={venue?.name}
          placeholder={t("namePlaceholder")}
          required
          maxLength={MAX_NAME_LENGTH}
          autoFocus
          {...invalid("name")}
        />
        {fieldError("name")}
      </Field>
      <Field data-invalid={!!errorFor("street") || undefined}>
        <FieldLabel htmlFor={id("street")}>{t("street")}</FieldLabel>
        <Input
          id={id("street")}
          name="street"
          maxLength={ADDRESS_LIMITS.street}
          defaultValue={venue?.address?.street}
          autoComplete="off"
          {...invalid("street")}
        />
        {fieldError("street")}
      </Field>
      <div className="grid gap-4 sm:grid-cols-[7rem_1fr_7rem]">
        <Field data-invalid={!!errorFor("postalCode") || undefined}>
          <FieldLabel htmlFor={id("postalCode")}>{t("postalCode")}</FieldLabel>
          <Input
            id={id("postalCode")}
            name="postalCode"
            maxLength={ADDRESS_LIMITS.postalCode}
            defaultValue={venue?.address?.postalCode}
            autoComplete="off"
            {...invalid("postalCode")}
          />
        </Field>
        <Field data-invalid={!!errorFor("city") || undefined}>
          <FieldLabel htmlFor={id("city")}>{t("city")}</FieldLabel>
          <Input
            id={id("city")}
            name="city"
            maxLength={ADDRESS_LIMITS.city}
            defaultValue={venue?.address?.city}
            autoComplete="off"
            {...invalid("city")}
          />
        </Field>
        <Field data-invalid={!!errorFor("country") || undefined}>
          <FieldLabel htmlFor={id("country")}>{t("country")}</FieldLabel>
          <NativeSelect id={id("country")} name="country" defaultValue={venue?.address?.country ?? DEFAULT_COUNTRY} {...invalid("country")}>
            {ADDRESS_COUNTRIES.map((c) => (
              <option key={c} value={c}>
                {countries(c)}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </div>
      {fieldError("postalCode")}
      {fieldError("city")}
      {fieldError("country")}
      <Field data-invalid={!!errorFor("defaultCapacity") || undefined}>
        <FieldLabel htmlFor={id("defaultCapacity")}>{t("capacity")}</FieldLabel>
        <Input
          id={id("defaultCapacity")}
          name="defaultCapacity"
          type="number"
          min={1}
          max={100000}
          defaultValue={venue?.defaultCapacity ?? ""}
          className="w-32"
          {...invalid("defaultCapacity")}
        />
        {fieldError("defaultCapacity")}
        <FieldDescription>{t("capacityHint")}</FieldDescription>
      </Field>
      <Field data-invalid={!!errorFor("notes") || undefined}>
        <FieldLabel htmlFor={id("notes")}>{t("notes")}</FieldLabel>
        <Textarea
          id={id("notes")}
          name="notes"
          defaultValue={venue?.notes ?? ""}
          maxLength={MAX_NOTES_LENGTH}
          rows={3}
          {...invalid("notes")}
        />
        {fieldError("notes")}
        <FieldDescription>{t("notesHint")}</FieldDescription>
      </Field>
    </FieldGroup>
  );
}

/** The "add a venue" button of the page header, with its dialog. */
export function AddVenue() {
  const t = useTranslations("venues");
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
      fields={ERROR_FIELDS}
      onSubmit={(form, run) => save(undefined, form, run)}
    >
      {({ errorFor }) => <VenueFields errorFor={errorFor} />}
    </FormDialog>
  );
}

export function VenueList({ venues }: { venues: Venue[] }) {
  const t = useTranslations("venues");
  const archive = useApiAction();
  const remove = useConfirm((venue: Venue) => apiRequest("DELETE", "/venues/{id}", { params: { id: venue.id } }));
  // The venue stays set while the dialog closes, so its fields do not empty out on the way.
  const [editing, setEditing] = useState<Venue>();
  const [editOpen, setEditOpen] = useState(false);
  const focusAfterDelete = useRef<HTMLDivElement>(null);

  const setArchived = (venue: Venue, archived: boolean) =>
    archive.run(() => apiRequest("PATCH", "/venues/{id}", { params: { id: venue.id }, body: { archived } }));

  return (
    <div ref={focusAfterDelete} tabIndex={-1} className="space-y-4 outline-none">
      {archive.error && (
        <Alert variant="destructive">
          <AlertDescription>{archive.error}</AlertDescription>
        </Alert>
      )}
      <DataTable
        rows={venues}
        rowKey={(venue) => venue.id}
        caption={t("title")}
        empty={<EmptyState text={t("empty")} />}
        rowClassName={(venue) => (venue.archived ? "text-muted-foreground" : undefined)}
        columns={[
          {
            head: t("name"),
            cell: (venue) => (
              <>
                <Link href={ROUTES.venue(venue.id)} className={tableLink}>
                  {venue.name}
                </Link>
                {venue.archived && (
                  <Badge variant="outline" className="ml-2">
                    {t("archived")}
                  </Badge>
                )}
              </>
            ),
          },
          {
            head: t("address"),
            className: "whitespace-normal",
            cell: (venue) =>
              venue.address ? (
                <span className="flex flex-wrap items-center gap-x-2">
                  {formatAddress(venue.address)}
                  <a
                    href={routeUrl(venue.address)}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t("routeLabel", { name: venue.name })}
                    className="inline-flex items-center gap-1 text-sm text-brand underline-offset-4 hover:underline"
                  >
                    {t("route")}
                    <ExternalLinkIcon className="size-3.5" aria-hidden />
                  </a>
                </span>
              ) : (
                <span className="text-muted-foreground">{t("noAddress")}</span>
              ),
          },
          { head: t("capacity"), className: "w-28 text-right tabular-nums", cell: (venue) => venue.defaultCapacity ?? "–" },
          {
            head: <span className="sr-only">{t("actions")}</span>,
            className: "w-24 text-right",
            cell: (venue) => (
              <div className="flex justify-end gap-1">
                <IconButton
                  icon={<PencilIcon />}
                  label={t("edit")}
                  subject={venue.name}
                  onClick={() => {
                    setEditing(venue);
                    setEditOpen(true);
                  }}
                />
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <BusyButton variant="ghost" size="icon" aria-label={`${t("actions")}: ${venue.name}`} pending={archive.pending}>
                        <MoreHorizontalIcon />
                      </BusyButton>
                    }
                  />
                  <DropdownMenuContent align="end">
                    {venue.archived ? (
                      <DropdownMenuItem onClick={() => void setArchived(venue, false)}>
                        <ArchiveRestoreIcon />
                        {t("restore")}
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem onClick={() => void setArchived(venue, true)}>
                        <ArchiveIcon />
                        {t("archive")}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem variant="destructive" onClick={() => remove.ask(venue)}>
                      <Trash2Icon />
                      {t("delete")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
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
        fields={ERROR_FIELDS}
        onSubmit={(form, run) => save(editing, form, run)}
      >
        {({ errorFor }) => <VenueFields venue={editing} errorFor={errorFor} />}
      </FormDialog>

      <ConfirmDialog
        {...remove.props}
        title={t("deleteTitle", { name: remove.target?.name ?? "" })}
        description={t("deleteDescription")}
        confirmLabel={t("delete")}
        returnFocus={focusAfterDelete}
      />
    </div>
  );
}
