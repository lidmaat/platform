"use client";

import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import {
  ConfirmDialog,
  DataTable,
  type Fail,
  FormDialog,
  IconButton,
  LocalizedNameFields,
  type Run,
  useConfirm,
} from "@/components/dashboard/crud";
import { Section } from "@/components/dashboard/page-parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MAX_TITLE_LENGTH } from "@/core/constants";
import { LOCALE_NAMES, type Locale, orderLocales } from "@/core/locale";
import { centsToInput, CURRENCY, parseEuros } from "@/core/money";
import { resolveText } from "@/core/text";
import { apiRequest } from "@/lib/api-client";
import { errorId, invalidProps, localizedFields } from "@/lib/forms";
import type { Extra } from "@/modules/events";

/** `revenueCents` null: whoever looks may not see money. */
type Row = Omit<Extra, "revenueCents"> & { revenueCents: number | null };

export function ExtraList({
  eventId,
  extras,
  canManage,
  locales,
  defaultLocale,
}: {
  eventId: string;
  extras: Row[];
  canManage: boolean;
  locales: readonly Locale[];
  defaultLocale: Locale;
}) {
  const t = useTranslations("events.extras");
  const format = useFormatter();
  const ordered = orderLocales({ locales, defaultLocale });
  const [editing, setEditing] = useState<Row>();
  const [editOpen, setEditOpen] = useState(false);
  const remove = useConfirm((e: Row) => apiRequest("DELETE", "/extras/{id}", { params: { id: e.id } }));
  const focusAfterDelete = useRef<HTMLDivElement>(null);
  const name = (e: Row) => resolveText(e.name, defaultLocale, defaultLocale);
  const money = (cents: number) => format.number(cents / 100, { style: "currency", currency: CURRENCY });

  async function save(extra: Row | undefined, form: FormData, run: Run, fail: Fail) {
    const text = (field: string) => String(form.get(field) ?? "").trim();
    const count = (field: string) => (text(field) ? Number(text(field)) : null);
    const priceCents = parseEuros(text("price"));
    if (priceCents === null) {
      fail(t("priceInvalid"), "price");
      return false;
    }
    const body = {
      name: localizedFields(ordered, (l) => text(`name-${l}`)),
      description: localizedFields(ordered, (l) => text(`description-${l}`)),
      priceCents,
      stock: count("stock"),
      maxPerOrder: count("maxPerOrder"),
      active: form.has("active"),
    };
    return run(() =>
      extra
        ? apiRequest("PATCH", "/extras/{id}", { params: { id: extra.id }, body })
        : apiRequest("POST", "/events/{id}/extras", { params: { id: eventId }, body }),
    );
  }

  const fields = (extra: Row | undefined, errorFor: (field: string) => string | null) => {
    const id = (field: string) => `extra-${extra?.id ?? "new"}-${field}`;
    const number = (field: "stock" | "maxPerOrder", min: number, max: number) => (
      <Field>
        <FieldLabel htmlFor={id(field)}>{t(field)}</FieldLabel>
        <Input id={id(field)} name={field} type="number" min={min} max={max} defaultValue={extra?.[field] ?? ""} />
      </Field>
    );
    return (
      <FieldGroup>
        <LocalizedNameFields
          id={id}
          ordered={ordered}
          value={extra?.name}
          label={(language) => t("nameIn", { language })}
          optional={t("optional")}
          placeholder={t("namePlaceholder")}
          errorFor={errorFor}
        />
        <Field data-invalid={!!errorFor("price") || undefined}>
          <FieldLabel htmlFor={id("price")}>{t("price")}</FieldLabel>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">€</span>
            <Input
              id={id("price")}
              name="price"
              inputMode="decimal"
              required
              defaultValue={extra ? centsToInput(extra.priceCents) : ""}
              placeholder="2,50"
              className="w-28"
              {...invalidProps(id("price"), errorFor("price"))}
            />
          </div>
          <FieldError id={errorId(id("price"))}>{errorFor("price")}</FieldError>
        </Field>
        <div className="grid items-end gap-4 sm:grid-cols-2">
          {number("stock", 0, 1_000_000)}
          {number("maxPerOrder", 1, 100)}
        </div>
        {ordered.map((l) => (
          <Field key={l}>
            <FieldLabel htmlFor={id(`description-${l}`)}>{t("descriptionIn", { language: LOCALE_NAMES[l] })}</FieldLabel>
            <Input
              id={id(`description-${l}`)}
              name={`description-${l}`}
              lang={l}
              defaultValue={extra?.description[l] ?? ""}
              maxLength={MAX_TITLE_LENGTH}
            />
          </Field>
        ))}
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="active" defaultChecked={extra?.active ?? true} className="mt-0.5 size-4" />
          <span>
            {t("active")}
            <span className="block text-muted-foreground">{t("activeHint")}</span>
          </span>
        </label>
      </FieldGroup>
    );
  };
  const formProps = { className: "max-h-[90svh] overflow-y-auto", submitLabel: t("save") };

  return (
    <Section title={t("title")} description={t("description")}>
      <div ref={focusAfterDelete} tabIndex={-1} className="space-y-4 outline-none">
        <DataTable
          rows={extras}
          rowKey={(e) => e.id}
          caption={t("title")}
          empty={<p className="text-muted-foreground">{t("empty")}</p>}
          columns={[
            {
              head: t("name"),
              cell: (e) => (
                <>
                  {name(e)}
                  {!e.active && (
                    <Badge variant="outline" className="ml-2">
                      {t("inactive")}
                    </Badge>
                  )}
                </>
              ),
            },
            { head: t("price"), className: "text-right tabular-nums", cell: (e) => money(e.priceCents) },
            {
              head: t("sold"),
              className: "text-right tabular-nums",
              cell: (e) => (e.stock === null ? format.number(e.sold) : t("soldOf", { sold: e.sold, stock: e.stock })),
            },
            { head: t("handedOut"), className: "text-right tabular-nums", cell: (e) => format.number(e.handedOut) },
            ...(extras.some((e) => e.revenueCents !== null)
              ? [{ head: t("revenue"), className: "text-right tabular-nums", cell: (e: Row) => money(e.revenueCents ?? 0) }]
              : []),
            ...(canManage
              ? [
                  {
                    head: <span className="sr-only">{t("actions")}</span>,
                    className: "w-24 text-right",
                    cell: (e: Row) => (
                      <div className="flex justify-end gap-1">
                        <IconButton
                          icon={<PencilIcon />}
                          label={t("edit")}
                          subject={name(e)}
                          onClick={() => {
                            setEditing(e);
                            setEditOpen(true);
                          }}
                        />
                        <IconButton icon={<Trash2Icon />} label={t("delete")} subject={name(e)} onClick={() => remove.ask(e)} />
                      </div>
                    ),
                  },
                ]
              : []),
          ]}
        />
        {canManage && (
          <FormDialog
            {...formProps}
            trigger={
              <Button variant="outline">
                <PlusIcon />
                {t("add")}
              </Button>
            }
            title={t("createTitle")}
            onSubmit={(form, run, fail) => save(undefined, form, run, fail)}
          >
            {({ errorFor }) => fields(undefined, errorFor)}
          </FormDialog>
        )}
      </div>
      <FormDialog
        {...formProps}
        open={editOpen}
        onOpenChange={setEditOpen}
        title={t("editTitle")}
        onSubmit={(form, run, fail) => save(editing, form, run, fail)}
      >
        {({ errorFor }) => fields(editing, errorFor)}
      </FormDialog>
      <ConfirmDialog
        {...remove.props}
        title={t("deleteTitle", { name: remove.target ? name(remove.target) : "" })}
        description={t("deleteDescription")}
        confirmLabel={t("delete")}
        returnFocus={focusAfterDelete}
      />
    </Section>
  );
}
