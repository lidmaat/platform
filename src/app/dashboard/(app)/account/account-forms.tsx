"use client";

import { useTranslations } from "next-intl";
import { submitHandler, useProblemText, useSubmit } from "@/lib/forms";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MAX_NAME_LENGTH, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/core/constants";
import { SaveBar, Section, type Status } from "@/components/dashboard/page-parts";
import { useRouter } from "next/navigation";
import { apiRequest } from "@/lib/api-client";

export function PasswordForm() {
  const t = useTranslations("account.password");
  const common = useTranslations("common");
  const { pending, error, setError, submit } = useSubmit();
  const [changed, setChanged] = useState(false);
  const status: Status | null = error ? { ok: false, text: error } : changed ? { ok: true, text: t("changed") } : null;

  function onSubmit(form: FormData, element: HTMLFormElement) {
    const newPassword = String(form.get("newPassword"));
    setChanged(false);
    if (newPassword !== String(form.get("confirm"))) return setError(t("mismatch"));
    return submit(async () => {
      const { error } = await authClient.changePassword({
        currentPassword: String(form.get("currentPassword")),
        newPassword,
        // Everyone else using this account is signed out; this browser stays signed in.
        revokeOtherSessions: true,
      });
      if (error?.code === "INVALID_PASSWORD") return t("wrongCurrent");
      if (error) return error.status === 429 ? t("tooManyAttempts") : common("unexpectedError");
      element.reset();
      setChanged(true);
    });
  }

  return (
    <Section title={t("title")} description={t("description")}>
      <form onSubmit={(event) => submitHandler((form) => onSubmit(form, event.currentTarget))(event)}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="currentPassword">{t("current")}</FieldLabel>
            <Input id="currentPassword" name="currentPassword" type="password" autoComplete="current-password" required />
          </Field>
          <Field>
            <FieldLabel htmlFor="newPassword">{t("new")}</FieldLabel>
            <Input
              id="newPassword"
              name="newPassword"
              type="password"
              autoComplete="new-password"
              minLength={MIN_PASSWORD_LENGTH}
              maxLength={MAX_PASSWORD_LENGTH}
              required
            />
            <FieldDescription>{t("hint", { min: MIN_PASSWORD_LENGTH })}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="confirm">{t("confirm")}</FieldLabel>
            <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required />
          </Field>
          <SaveBar pending={pending} status={status} label={t("submit")} />
        </FieldGroup>
      </form>
    </Section>
  );
}

export function ProfileForm({ name, email }: { name: string; email: string }) {
  const t = useTranslations("account.profile");
  const problemText = useProblemText();
  const router = useRouter();
  const [status, setStatus] = useState<Status | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(form: FormData) {
    setPending(true);
    setStatus(null);
    const result = await apiRequest("PATCH", "/me", { body: { name: String(form.get("name")) } });
    setPending(false);
    setStatus(result.ok ? { ok: true, text: t("saved") } : { ok: false, text: problemText(result.problem) });
    if (result.ok) router.refresh();
  }

  return (
    <Section title={t("title")}>
      <form onSubmit={submitHandler(onSubmit)}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="name">{t("name")}</FieldLabel>
            <Input id="name" name="name" defaultValue={name} autoComplete="name" maxLength={MAX_NAME_LENGTH} required />
          </Field>
          <Field>
            <FieldLabel htmlFor="email">{t("email")}</FieldLabel>
            <Input id="email" type="email" value={email} readOnly />
            <FieldDescription>{t("emailHint")}</FieldDescription>
          </Field>
          <SaveBar pending={pending} status={status} label={t("submit")} />
        </FieldGroup>
      </form>
    </Section>
  );
}
