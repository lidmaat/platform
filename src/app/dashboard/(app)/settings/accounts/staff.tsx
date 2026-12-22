"use client";

import { CrownIcon, MailIcon, ShieldCheckIcon, UserMinusIcon, UserPlusIcon, XIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { ConfirmDialog, DataTable, FormDialog, IconButton, useConfirm } from "@/components/dashboard/crud";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiRequest } from "@/lib/api-client";
import { useApiAction } from "@/lib/forms";

/**
 * A role as these lists show it. `assignable`: with nothing more than the viewer may do (design doc 05 §6); `inviteDays`: how
 * long an invite for it works (src/core/security/permissions.ts).
 */
export type RoleOption = { id: string; key: string | null; name: string; assignable: boolean; inviteDays: number };

function RoleSelect({
  roles,
  value,
  onChange,
  name,
  id,
  disabled,
  label,
}: {
  roles: RoleOption[];
  value: string;
  onChange: (roleId: string) => void;
  name?: string;
  id?: string;
  disabled?: boolean;
  label?: string;
}) {
  const items = roles.map((role) => ({ value: role.id, label: role.name }));
  return (
    <Select items={items} value={value} onValueChange={(v) => v && onChange(v)} name={name} disabled={disabled}>
      <SelectTrigger id={id} size="sm" className="w-36" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The role an invite starts with: the box office, the usual new helper, when you may give it. */
const initialRole = (roles: RoleOption[]) => (roles.find((r) => r.key === "box_office") ?? roles[0])?.id ?? "";

/** The "invite someone" button of the page header, with its dialog. Only roles you may give. */
export function InviteButton({ roles }: { roles: RoleOption[] }) {
  const t = useTranslations("accounts.inviteDialog");
  const [role, setRole] = useState(() => initialRole(roles));

  return (
    <FormDialog
      trigger={
        <Button>
          <UserPlusIcon />
          {t("open")}
        </Button>
      }
      onOpenChange={(open) => open && setRole(initialRole(roles))}
      title={t("title")}
      description={t("description", { days: roles.find((r) => r.id === role)?.inviteDays ?? 7 })}
      submitLabel={t("submit")}
      onSubmit={(form, run) =>
        run(() => apiRequest("POST", "/staff/invites", { body: { email: String(form.get("email")), roleId: role } }))
      }
    >
      {() => (
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="invite-email">{t("email")}</FieldLabel>
            <Input id="invite-email" name="email" type="email" autoComplete="off" required autoFocus />
          </Field>
          <Field>
            <FieldLabel htmlFor="invite-role">{t("role")}</FieldLabel>
            <RoleSelect id="invite-role" name="role" roles={roles} value={role} onChange={setRole} />
          </Field>
        </FieldGroup>
      )}
    </FormDialog>
  );
}

/** A staff member as the page hands it over. `mayChange`: their role has nothing more than the viewer may do. */
type Member = {
  id: string;
  userId: string;
  name: string;
  email: string;
  roleId: string;
  roleName: string;
  isAdmin: boolean;
  isOwner: boolean;
  twoFactorEnabled: boolean;
  mayChange: boolean;
};

export function MemberList({ members, roles, currentUserId }: { members: Member[]; roles: RoleOption[]; currentUserId: string }) {
  const t = useTranslations("accounts");
  const assignable = roles.filter((r) => r.assignable);
  const changeRole = useApiAction();
  const remove = useConfirm((member: Member) => apiRequest("DELETE", "/staff/{id}", { params: { id: member.id } }));
  const handOver = useConfirm((member: Member) => apiRequest("POST", "/staff/{id}/ownership", { params: { id: member.id } }));
  const focusAfterAction = useRef<HTMLElement>(null);
  const youAreOwner = members.some((m) => m.isOwner && m.userId === currentUserId);

  return (
    <section ref={focusAfterAction} tabIndex={-1} className="space-y-3 outline-none">
      <h2 className="text-lg font-semibold">{t("members.title")}</h2>
      {changeRole.error && (
        <Alert variant="destructive">
          <AlertDescription>{changeRole.error}</AlertDescription>
        </Alert>
      )}
      <DataTable
        rows={members}
        rowKey={(member) => member.id}
        caption={t("members.title")}
        empty={null}
        columns={[
          {
            head: t("members.person"),
            cell: (member) => (
              <>
                <div className="font-medium">
                  {member.name}
                  {member.userId === currentUserId && (
                    <Badge variant="secondary" className="ml-2">
                      {t("members.you")}
                    </Badge>
                  )}
                  {member.isOwner && (
                    <Badge variant="outline" className="ml-2" title={t("members.ownerTitle")}>
                      <CrownIcon />
                      {t("members.owner")}
                    </Badge>
                  )}
                  {member.twoFactorEnabled && (
                    <Badge variant="outline" className="ml-2" title={t("members.twoFactorTitle")}>
                      <ShieldCheckIcon />
                      {t("members.twoFactor")}
                    </Badge>
                  )}
                </div>
                <div className="text-muted-foreground">{member.email}</div>
              </>
            ),
          },
          {
            head: t("members.role"),
            // The owner's role and access are not for other admins to change; nor is the role of someone who may do more.
            cell: (member) =>
              member.userId === currentUserId || member.isOwner || !member.mayChange ? (
                <span>{member.roleName}</span>
              ) : (
                <RoleSelect
                  roles={assignable}
                  value={member.roleId}
                  onChange={(roleId) =>
                    void changeRole.run(() => apiRequest("PATCH", "/staff/{id}", { params: { id: member.id }, body: { roleId } }))
                  }
                  disabled={changeRole.pending}
                  label={t("members.roleOf", { name: member.name })}
                />
              ),
          },
          {
            head: <span className="sr-only">{t("members.actions")}</span>,
            className: "w-24 text-right whitespace-nowrap",
            cell: (member) => {
              const fixed = member.userId === currentUserId || member.isOwner || !member.mayChange;
              return (
                <>
                  {youAreOwner && member.userId !== currentUserId && member.isAdmin && (
                    <IconButton
                      icon={<CrownIcon />}
                      label={t("members.handOverTo", { name: member.name })}
                      onClick={() => handOver.ask(member)}
                    />
                  )}
                  {!fixed && (
                    <IconButton
                      icon={<UserMinusIcon />}
                      label={t("members.removeOf", { name: member.name })}
                      onClick={() => remove.ask(member)}
                    />
                  )}
                </>
              );
            },
          },
        ]}
      />

      <ConfirmDialog
        {...handOver.props}
        title={t("members.handOverTitle", { name: handOver.target?.name ?? "" })}
        description={t("members.handOverDescription", { name: handOver.target?.name ?? "" })}
        confirmLabel={t("members.handOverConfirm")}
        destructive={false}
        returnFocus={focusAfterAction}
      />
      <ConfirmDialog
        {...remove.props}
        title={t("members.removeTitle", { name: remove.target?.name ?? "" })}
        description={t("members.removeDescription")}
        confirmLabel={t("members.removeConfirm")}
        returnFocus={focusAfterAction}
      />
    </section>
  );
}

/** An open invite as the page hands it over. */
type Invite = { id: string; email: string; invitedBy: string | null; roleName: string; expiresAt: string; expired: boolean };

export function InviteList({ invites }: { invites: Invite[] }) {
  const t = useTranslations("accounts.invites");
  const format = useFormatter();
  const { run, pending, error } = useApiAction();
  const revoke = useConfirm((invite: Invite) => apiRequest("DELETE", "/staff/invites/{id}", { params: { id: invite.id } }));
  const [notice, setNotice] = useState<string | null>(null);
  const focusAfterRevoke = useRef<HTMLElement>(null);

  async function resend(invite: Invite) {
    setNotice(null);
    if (await run(() => apiRequest("POST", "/staff/invites/{id}/resend", { params: { id: invite.id } }))) {
      setNotice(t("resent", { email: invite.email }));
    }
  }

  return (
    <section ref={focusAfterRevoke} tabIndex={-1} className="space-y-3 outline-none">
      <h2 className="text-lg font-semibold">{t("title")}</h2>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {notice && !error && (
        <Alert>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}
      <DataTable
        rows={invites}
        rowKey={(invite) => invite.id}
        caption={t("title")}
        empty={null}
        columns={[
          {
            head: t("email"),
            cell: (invite) => (
              <>
                <div className="font-medium">{invite.email}</div>
                {invite.invitedBy && <div className="text-muted-foreground">{t("invitedBy", { name: invite.invitedBy })}</div>}
              </>
            ),
          },
          { head: t("role"), cell: (invite) => invite.roleName },
          {
            head: t("status"),
            cell: (invite) =>
              invite.expired ? (
                <Badge variant="outline">{t("expired")}</Badge>
              ) : (
                <span className="text-muted-foreground">
                  {t("validUntil", { date: format.dateTime(new Date(invite.expiresAt), { dateStyle: "medium" }) })}
                </span>
              ),
          },
          {
            head: <span className="sr-only">{t("actions")}</span>,
            className: "w-24 text-right whitespace-nowrap",
            cell: (invite) => (
              <>
                <IconButton
                  icon={<MailIcon />}
                  label={t("resendTo", { email: invite.email })}
                  disabled={pending}
                  onClick={() => void resend(invite)}
                />
                <IconButton
                  icon={<XIcon />}
                  label={t("revokeFor", { email: invite.email })}
                  disabled={pending}
                  onClick={() => {
                    setNotice(null);
                    revoke.ask(invite);
                  }}
                />
              </>
            ),
          },
        ]}
      />

      <ConfirmDialog
        {...revoke.props}
        title={t("revokeTitle", { email: revoke.target?.email ?? "" })}
        description={t("revokeDescription")}
        confirmLabel={t("revoke")}
        returnFocus={focusAfterRevoke}
      />
    </section>
  );
}
