"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { FormError } from "@/components/dashboard/page-parts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MAX_NAME_LENGTH, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, ROUTES } from "@/core/constants";
import { RESET_LINK_MINUTES, TRUST_DEVICE_DAYS } from "@/core/security/permissions";
import { apiRequest } from "@/lib/api-client";
import { errorId, invalidProps, LEAVING, submitHandler, useProblemText, useSubmit } from "@/lib/forms";
import { quietLink } from "@/lib/utils";
import { authClient, needsTwoFactor, normalizeCode, TOTP_PATTERN } from "@/lib/auth-client";
import { BusyButton } from "@/components/common/busy-button";

// The forms of the public pages: sign in (with the 2FA step), forgot and reset password, and
// accepting an invite. The setup wizard shares `PasswordPair` and `useAuthForm`.

/** A text field of a form; "" when it is missing (a plain `String(form.get(..))` would say "null"). */
const text = (form: FormData, key: string) => String(form.get(key) ?? "");

/**
 * The busy/error state of a form (see `useSubmit`), plus the check that password and
 * confirmation are the same: `passwordsMatch(form)` marks the confirm field when they are not.
 */
export function useAuthForm() {
  const submit = useSubmit();
  const [mismatch, setMismatch] = useState(false);

  function passwordsMatch(form: FormData) {
    const same = text(form, "password") === text(form, "confirm");
    setMismatch(!same);
    return same;
  }

  return { ...submit, mismatch, passwordsMatch };
}

/** The card every public form sits in. */
function AuthCard({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1>{title}</h1>
        </CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className={className}>{children}</CardContent>
    </Card>
  );
}

/** A new password and its confirmation; a mismatch is shown on the confirm field. */
export function PasswordPair({
  labels,
  mismatch,
  autoFocus,
}: {
  labels: { password: string; hint: string; confirm: string; mismatch: string };
  mismatch: boolean;
  autoFocus?: boolean;
}) {
  const problem = mismatch ? labels.mismatch : null;
  return (
    <>
      <Field>
        <FieldLabel htmlFor="password">{labels.password}</FieldLabel>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={MAX_PASSWORD_LENGTH}
          required
          autoFocus={autoFocus}
        />
        <FieldDescription>{labels.hint}</FieldDescription>
      </Field>
      <Field data-invalid={mismatch || undefined}>
        <FieldLabel htmlFor="confirm">{labels.confirm}</FieldLabel>
        <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required {...invalidProps("confirm", problem)} />
        {problem && <FieldError id={errorId("confirm")}>{problem}</FieldError>}
      </Field>
    </>
  );
}

/**
 * Second step of signing in when the account has 2FA: a code from the authenticator app,
 * or one of the backup codes. Better Auth sets the session cookie once the code is right.
 */
function TwoFactorStep({ onVerified, onRestart }: { onVerified: () => void; onRestart: () => void }) {
  const t = useTranslations("twoFactorStep");
  const [useBackup, setUseBackup] = useState(false);
  const { pending, error, setError, submit } = useAuthForm();

  function onSubmit(form: FormData) {
    const code = normalizeCode(form.get("code"));
    const trustDevice = form.get("trust") === "on";
    return submit(async () => {
      const { error } = useBackup
        ? await authClient.twoFactor.verifyBackupCode({ code, trustDevice })
        : await authClient.twoFactor.verifyTotp({ code, trustDevice });
      if (!error) return void onVerified();
      if (error.code === "INVALID_TWO_FACTOR_COOKIE") return t("expired");
      if (error.code === "ACCOUNT_TEMPORARILY_LOCKED" || error.status === 429) return t("locked");
      return t(useBackup ? "invalidBackupCode" : "invalidCode");
    });
  }

  return (
    <form onSubmit={submitHandler(onSubmit)}>
      <FieldGroup>
        <p className="text-sm text-muted-foreground">{t(useBackup ? "backupDescription" : "description")}</p>
        <Field>
          <FieldLabel htmlFor="code">{t(useBackup ? "backupCode" : "code")}</FieldLabel>
          <Input
            key={useBackup ? "backup" : "totp"}
            id="code"
            name="code"
            autoComplete="one-time-code"
            inputMode={useBackup ? "text" : "numeric"}
            pattern={useBackup ? undefined : TOTP_PATTERN}
            required
            autoFocus
          />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="trust" />
          {t("trustDevice", { days: TRUST_DEVICE_DAYS })}
        </label>
        <FormError message={error} />
        <BusyButton type="submit" pending={pending}>
          {t("submit")}
        </BusyButton>
        <div className="flex flex-wrap justify-between gap-2 text-sm">
          <button
            type="button"
            className={quietLink}
            onClick={() => {
              setUseBackup(!useBackup);
              setError(null);
            }}
          >
            {t(useBackup ? "useApp" : "useBackup")}
          </button>
          <button type="button" className={quietLink} onClick={onRestart}>
            {t("restart")}
          </button>
        </div>
      </FieldGroup>
    </form>
  );
}

export function LoginForm({
  passwordChanged = false,
  ssoFailed = false,
  startWithCode = false,
}: {
  passwordChanged?: boolean;
  ssoFailed?: boolean;
  /** The first step is done already, elsewhere (single sign-on). */
  startWithCode?: boolean;
}) {
  const t = useTranslations("login");
  const router = useRouter();
  const { pending, error, submit } = useAuthForm();
  const [twoFactor, setTwoFactor] = useState(startWithCode);

  function signedIn() {
    router.replace(ROUTES.dashboard);
    router.refresh();
  }

  function onSubmit(form: FormData) {
    return submit(async () => {
      const { data, error } = await authClient.signIn.email({ email: text(form, "email"), password: text(form, "password") });
      // Same message for unknown address and wrong password.
      if (error) return t(error.status === 429 ? "tooManyAttempts" : "invalidCredentials");
      // Password was right; the account also has 2FA.
      if (needsTwoFactor(data)) return void setTwoFactor(true);
      signedIn();
      return LEAVING;
    });
  }

  if (twoFactor) {
    return (
      <AuthCard title={t("twoFactorTitle")}>
        <TwoFactorStep onVerified={signedIn} onRestart={() => setTwoFactor(false)} />
      </AuthCard>
    );
  }

  return (
    <AuthCard title={t("title")} description={t("description")}>
      <form onSubmit={submitHandler(onSubmit)}>
        <FieldGroup>
          {passwordChanged && !error && (
            <Alert>
              <AlertDescription>{t("passwordChanged")}</AlertDescription>
            </Alert>
          )}
          {ssoFailed && !error && (
            <Alert>
              <AlertDescription>{t("ssoFailed")}</AlertDescription>
            </Alert>
          )}
          <Field>
            <FieldLabel htmlFor="email">{t("email")}</FieldLabel>
            <Input id="email" name="email" type="email" autoComplete="username" required autoFocus />
          </Field>
          <Field>
            <div className="flex items-center justify-between">
              <FieldLabel htmlFor="password">{t("password")}</FieldLabel>
              <Link href={ROUTES.forgotPassword} className={quietLink}>
                {t("forgotPassword")}
              </Link>
            </div>
            <Input id="password" name="password" type="password" autoComplete="current-password" required />
          </Field>
          <FormError message={error} />
          <BusyButton type="submit" pending={pending}>
            {t("submit")}
          </BusyButton>
        </FieldGroup>
      </form>
    </AuthCard>
  );
}

export function ForgotPasswordForm() {
  const t = useTranslations("forgotPassword");
  const { pending, error, submit } = useAuthForm();
  const [sentTo, setSentTo] = useState<string | null>(null);

  function onSubmit(form: FormData) {
    return submit(async () => {
      const email = text(form, "email");
      // Same answer whether or not the address has an account.
      const { error } = await authClient.requestPasswordReset({ email });
      if (error) return error.status === 429 ? t("tooManyRequests") : t("failed");
      setSentTo(email);
    });
  }

  const backToLogin = (
    <Link href={ROUTES.login} className={buttonVariants({ variant: "link", size: "sm" })}>
      {t("backToLogin")}
    </Link>
  );

  if (sentTo) {
    return (
      <div role="alert">
        <AuthCard title={t("sentTitle")} description={t("sent", { email: sentTo, minutes: RESET_LINK_MINUTES })}>
          {backToLogin}
        </AuthCard>
      </div>
    );
  }

  return (
    <AuthCard title={t("title")} description={t("description")}>
      <form onSubmit={submitHandler(onSubmit)}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="email">{t("email")}</FieldLabel>
            <Input id="email" name="email" type="email" autoComplete="username" required autoFocus />
          </Field>
          <FormError message={error} />
          <BusyButton type="submit" pending={pending}>
            {t("submit")}
          </BusyButton>
          {backToLogin}
        </FieldGroup>
      </form>
    </AuthCard>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const t = useTranslations("resetPassword");
  const router = useRouter();
  const { pending, error, mismatch, passwordsMatch, submit } = useAuthForm();

  function onSubmit(form: FormData) {
    if (!passwordsMatch(form)) return;
    return submit(async () => {
      const { error } = await authClient.resetPassword({ newPassword: text(form, "password"), token });
      if (error) return error.code === "INVALID_TOKEN" ? t("invalid") : t("failed");
      router.replace(`${ROUTES.login}?reset=done`);
      return LEAVING;
    });
  }

  return (
    <AuthCard title={t("title")} description={t("description")}>
      <form onSubmit={submitHandler(onSubmit)}>
        <FieldGroup>
          <PasswordPair
            labels={{
              password: t("password"),
              hint: t("passwordHint", { min: MIN_PASSWORD_LENGTH }),
              confirm: t("confirmPassword"),
              mismatch: t("passwordMismatch"),
            }}
            mismatch={mismatch}
            autoFocus
          />
          <FormError message={error} />
          <BusyButton type="submit" pending={pending}>
            {t("submit")}
          </BusyButton>
        </FieldGroup>
      </form>
    </AuthCard>
  );
}

export function AcceptInviteForm({
  token,
  email,
  role,
  hasAccount,
  organizationName,
}: {
  token: string;
  email: string;
  /** The role's name, in the page's language. */
  role: string;
  hasAccount: boolean;
  organizationName: string;
}) {
  const t = useTranslations("invite");
  const problemText = useProblemText();
  const router = useRouter();
  const { pending, error, mismatch, passwordsMatch, submit } = useAuthForm();
  const [twoFactor, setTwoFactor] = useState(false);

  const accept = (body?: object) => apiRequest("POST", "/invites/{token}/accept", { params: { token }, body });

  function done() {
    router.replace(ROUTES.dashboard);
    router.refresh();
  }

  /** Signed in as the invited address: accept as that account. */
  async function acceptSignedIn() {
    const result = await accept();
    if (!result.ok) return problemText(result.problem);
    done();
    return LEAVING;
  }

  function onSubmit(form: FormData) {
    if (!hasAccount && !passwordsMatch(form)) return;
    const password = text(form, "password");
    return submit(async () => {
      if (hasAccount) {
        // Existing login: sign in first, then accept as that account.
        const signIn = await authClient.signIn.email({ email, password });
        if (signIn.error) return t(signIn.error.status === 429 ? "tooManyAttempts" : "invalidPassword");
        if (needsTwoFactor(signIn.data)) return void setTwoFactor(true);
        return acceptSignedIn();
      }
      const result = await accept({ name: text(form, "name"), password });
      if (!result.ok) return problemText(result.problem);
      const signIn = await authClient.signIn.email({ email, password });
      // The account exists now: when signing in fails, the login page is the way on.
      router.replace(signIn.error ? ROUTES.login : ROUTES.dashboard);
      if (!signIn.error) router.refresh();
      return LEAVING;
    });
  }

  if (twoFactor) {
    return (
      <AuthCard title={t("title", { organization: organizationName })} className="space-y-4">
        <FormError message={error} />
        <TwoFactorStep
          // A failure is shown above; one that is thrown is reported, not left unhandled.
          onVerified={() => void submit(acceptSignedIn).catch((err: unknown) => reportError(err))}
          onRestart={() => setTwoFactor(false)}
        />
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title={t("title", { organization: organizationName })}
      description={t(hasAccount ? "descriptionExisting" : "description", { role })}
    >
      <form onSubmit={submitHandler(onSubmit)}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="email">{t("email")}</FieldLabel>
            <Input id="email" name="email" type="email" autoComplete="username" value={email} readOnly />
          </Field>
          {hasAccount ? (
            <Field>
              <div className="flex items-center justify-between">
                <FieldLabel htmlFor="password">{t("currentPassword")}</FieldLabel>
                <Link href={ROUTES.forgotPassword} className={quietLink}>
                  {t("forgotPassword")}
                </Link>
              </div>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                maxLength={MAX_PASSWORD_LENGTH}
                required
                autoFocus
              />
            </Field>
          ) : (
            <>
              <Field>
                <FieldLabel htmlFor="name">{t("name")}</FieldLabel>
                <Input id="name" name="name" autoComplete="name" maxLength={MAX_NAME_LENGTH} required autoFocus />
              </Field>
              <PasswordPair
                labels={{
                  password: t("password"),
                  hint: t("passwordHint", { min: MIN_PASSWORD_LENGTH }),
                  confirm: t("confirmPassword"),
                  mismatch: t("passwordMismatch"),
                }}
                mismatch={mismatch}
              />
            </>
          )}
          <FormError message={error} />
          <BusyButton type="submit" pending={pending}>
            {t(hasAccount ? "submitExisting" : "submit")}
          </BusyButton>
        </FieldGroup>
      </form>
    </AuthCard>
  );
}
