"use client";

import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { ConfirmDialog, DataTable, FormDialog, IconButton, type Run, useConfirm } from "@/components/dashboard/crud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MAX_TITLE_LENGTH } from "@/core/constants";
import { LOCALE_NAMES, type Locale } from "@/core/locale";
import { type Permission, PERMISSION_GROUPS } from "@/core/security/permissions";
import { type LocalizedText, resolveText } from "@/core/text";
import { apiRequest } from "@/lib/api-client";
import { errorId, invalidProps, localizedFields } from "@/lib/forms";

// The roles page (design doc 05 §6): the roles with what they may do and who has them, and a form with a box per permission.
// Permissions the viewer does not have stay as they are (shown, not changeable): the server refuses them anyway.

type Languages = { locales: readonly Locale[]; defaultLocale: Locale };

type Role = {
  id: string;
  key: string | null;
  name: LocalizedText;
  permissions: Permission[];
  /** The admin role: every permission, cannot be changed or removed. */
  fixed: boolean;
  members: number;
  invites: number;
  /** The viewer's own role. */
  own: boolean;
};

const orderLocales = ({ locales, defaultLocale }: Languages) => [defaultLocale, ...locales.filter((l) => l !== defaultLocale)];

const errorFields = (ordered: Locale[]) => Object.fromEntries(ordered.map((l) => [`name.${l}`, `name-${l}`]));

/** The permissions a form gives: the ticked ones, and those of the role the viewer cannot change (their boxes are off). */
function chosen(form: FormData, role: Role | undefined, mine: readonly Permission[]): Permission[] {
  const ticked = form.getAll("permission").map(String);
  const kept = (role?.permissions ?? []).filter((p) => !mine.includes(p));
  return Object.values(PERMISSION_GROUPS)
    .flat()
    .filter((p) => ticked.includes(p) || kept.includes(p));
}

function save(role: Role | undefined, ordered: Locale[], mine: readonly Permission[], form: FormData, run: Run) {
  const body = { name: localizedFields(ordered, (l) => String(form.get(`name-${l}`) ?? "")), permissions: chosen(form, role, mine) };
  return run(() => (role ? apiRequest("PATCH", "/roles/{id}", { params: { id: role.id }, body }) : apiRequest("POST", "/roles", { body })));
}

function RoleFields({
  role,
  ordered,
  mine,
  errorFor,
}: {
  role?: Role;
  ordered: Locale[];
  mine: readonly Permission[];
  errorFor: (field: string) => string | null;
}) {
  const t = useTranslations("rolesPage");
  const labels = useTranslations("permissions");
  const groups = useTranslations("permissionGroups");
  const id = (field: string) => `role-${role?.id ?? "new"}-${field}`;

  return (
    <FieldGroup>
      {ordered.map((locale, i) => (
        <Field key={locale} data-invalid={!!errorFor(`name-${locale}`) || undefined}>
          <FieldLabel htmlFor={id(`name-${locale}`)}>
            {t("nameIn", { language: LOCALE_NAMES[locale] })}
            {i > 0 && <span className="font-normal text-muted-foreground"> ({t("optional")})</span>}
          </FieldLabel>
          <Input
            id={id(`name-${locale}`)}
            name={`name-${locale}`}
            lang={locale}
            defaultValue={role?.name[locale] ?? ""}
            placeholder={i === 0 ? t("namePlaceholder") : undefined}
            required={i === 0}
            maxLength={MAX_TITLE_LENGTH}
            autoFocus={i === 0}
            {...invalidProps(id(`name-${locale}`), errorFor(`name-${locale}`))}
          />
          <FieldError id={errorId(id(`name-${locale}`))}>{errorFor(`name-${locale}`)}</FieldError>
        </Field>
      ))}
      {(Object.keys(PERMISSION_GROUPS) as (keyof typeof PERMISSION_GROUPS)[]).map((group) => (
        <FieldSet key={group}>
          <FieldLegend variant="label">{groups(group)}</FieldLegend>
          <div className="space-y-3">
            {PERMISSION_GROUPS[group].map((permission) => {
              const yours = mine.includes(permission);
              return (
                <label key={permission} className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="permission"
                    value={permission}
                    defaultChecked={role?.permissions.includes(permission)}
                    disabled={!yours}
                    className="mt-0.5 size-4"
                  />
                  <span className={yours ? undefined : "text-muted-foreground"}>
                    <span className="font-medium">{labels(`${permission}.label`)}</span>
                    <span className="block text-muted-foreground">
                      {labels(`${permission}.description`)}
                      {!yours && ` ${t("notYours")}`}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </FieldSet>
      ))}
      <FieldDescription>{t("twoFactorNote")}</FieldDescription>
    </FieldGroup>
  );
}

/** The "new role" button of the page header, with its dialog. */
export function AddRole({ mine, ...languages }: Languages & { mine: Permission[] }) {
  const t = useTranslations("rolesPage");
  const ordered = orderLocales(languages);
  return (
    <FormDialog
      trigger={
        <Button>
          <PlusIcon />
          {t("new")}
        </Button>
      }
      title={t("createTitle")}
      description={t("formDescription")}
      submitLabel={t("create")}
      fields={errorFields(ordered)}
      className="max-h-[90vh] overflow-y-auto"
      onSubmit={(form, run) => save(undefined, ordered, mine, form, run)}
    >
      {({ errorFor }) => <RoleFields ordered={ordered} mine={mine} errorFor={errorFor} />}
    </FormDialog>
  );
}

export function RoleList({
  roles,
  mine,
  locale,
  locales,
  defaultLocale,
}: { roles: Role[]; mine: Permission[]; locale: Locale } & Languages) {
  const t = useTranslations("rolesPage");
  const labels = useTranslations("permissions");
  const ordered = orderLocales({ locales, defaultLocale });
  const name = (r: Role) => resolveText(r.name, locale, defaultLocale);
  const remove = useConfirm((role: Role) => apiRequest("DELETE", "/roles/{id}", { params: { id: role.id } }));
  // The role stays set while the dialog closes, so its fields do not empty out on the way.
  const [editing, setEditing] = useState<Role>();
  const [editOpen, setEditOpen] = useState(false);
  const focusAfterDelete = useRef<HTMLDivElement>(null);

  return (
    <div ref={focusAfterDelete} tabIndex={-1} className="outline-none">
      <DataTable
        rows={roles}
        rowKey={(role) => role.id}
        caption={t("title")}
        empty={null}
        columns={[
          {
            head: t("role"),
            cell: (role) => (
              <span className="font-medium">
                {name(role)}
                {role.own && (
                  <Badge variant="secondary" className="ml-2">
                    {t("yours")}
                  </Badge>
                )}
              </span>
            ),
          },
          {
            head: t("rights"),
            cell: (role) => (
              <span className="text-muted-foreground">
                {role.fixed
                  ? t("allRights")
                  : role.permissions.length
                    ? role.permissions.map((p) => labels(`${p}.label`)).join(", ")
                    : t("noRights")}
              </span>
            ),
          },
          {
            head: t("people"),
            className: "whitespace-nowrap",
            cell: (role) => t("peopleCount", { members: role.members, invites: role.invites }),
          },
          {
            head: <span className="sr-only">{t("role")}</span>,
            className: "w-24 text-right whitespace-nowrap",
            cell: (role) =>
              role.fixed || role.own ? null : (
                <>
                  <IconButton
                    icon={<PencilIcon />}
                    label={t("edit", { name: name(role) })}
                    onClick={() => {
                      setEditing(role);
                      setEditOpen(true);
                    }}
                  />
                  {role.members + role.invites === 0 ? (
                    <IconButton icon={<Trash2Icon />} label={t("remove", { name: name(role) })} onClick={() => remove.ask(role)} />
                  ) : (
                    <IconButton
                      icon={<Trash2Icon />}
                      label={`${t("remove", { name: name(role) })}: ${t("inUse")}`}
                      disabled
                      onClick={() => {}}
                    />
                  )}
                </>
              ),
          },
        ]}
      />

      <FormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        title={t("editTitle")}
        description={t("formDescription")}
        submitLabel={t("save")}
        fields={errorFields(ordered)}
        className="max-h-[90vh] overflow-y-auto"
        onSubmit={(form, run) => save(editing, ordered, mine, form, run)}
      >
        {({ errorFor }) => editing && <RoleFields role={editing} ordered={ordered} mine={mine} errorFor={errorFor} />}
      </FormDialog>

      <ConfirmDialog
        {...remove.props}
        title={t("removeTitle", { name: remove.target ? name(remove.target) : "" })}
        description={t("removeDescription")}
        confirmLabel={t("removeConfirm")}
        returnFocus={focusAfterDelete}
      />
    </div>
  );
}
