"use client";

import { PRODUCT_NAME } from "@/core/constants";
import { submitHandler, useSubmit } from "@/lib/forms";
import { CopyIcon, DownloadIcon, ShieldCheckIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { TOTP_PATTERN, authClient, normalizeCode } from "@/lib/auth-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { FormError, Section } from "@/components/dashboard/page-parts";
import { BusyButton } from "@/components/common/busy-button";

// Each dialog step. Enabling: password → scan the QR code and confirm a code → backup codes.
type Flow =
  | { step: "enable-password" }
  | { step: "enable-scan"; totpURI: string; backupCodes: string[] }
  | { step: "codes"; backupCodes: string[] }
  | { step: "regenerate-password" }
  | { step: "disable-password" };

export function TwoFactorSection({ enabled, issuer }: { enabled: boolean; issuer: string }) {
  const t = useTranslations("account.twoFactor");
  const router = useRouter();
  const [flow, setFlow] = useState<Flow | null>(null);

  /** `changed`: 2FA was turned on, off or got new codes, so the page must be read again. */
  function close(changed = false) {
    setFlow(null);
    if (changed) router.refresh();
  }

  return (
    <Section title={t("title")} description={t("description")}>
      <div className="flex flex-wrap items-center gap-3">
        <Badge variant={enabled ? "default" : "outline"}>
          {enabled && <ShieldCheckIcon />}
          {t(enabled ? "on" : "off")}
        </Badge>
        {enabled ? (
          <>
            <Button variant="outline" size="sm" onClick={() => setFlow({ step: "regenerate-password" })}>
              {t("regenerate")}
            </Button>
            <Button variant="destructive" size="sm" onClick={() => setFlow({ step: "disable-password" })}>
              {t("disable")}
            </Button>
          </>
        ) : (
          <Button size="sm" onClick={() => setFlow({ step: "enable-password" })}>
            {t("enable")}
          </Button>
        )}
      </div>

      {/* The backup codes are shown once: only the button below them closes that step, not
          Esc or a click next to it, so nobody loses them by accident. */}
      <Dialog open={!!flow} onOpenChange={(open) => !open && flow?.step !== "codes" && close()}>
        <DialogContent showCloseButton={flow?.step !== "codes"}>
          {flow?.step === "enable-password" && (
            <PasswordStep
              title={t("enableTitle")}
              description={t("enableDescription")}
              submit={t("next")}
              action={async (password) => {
                const { data, error } = await authClient.twoFactor.enable({ password, issuer, method: "totp" });
                if (data?.method === "totp") setFlow({ step: "enable-scan", totpURI: data.totpURI, backupCodes: data.backupCodes });
                return error;
              }}
            />
          )}
          {flow?.step === "enable-scan" && (
            <ScanStep totpURI={flow.totpURI} onVerified={() => setFlow({ step: "codes", backupCodes: flow.backupCodes })} />
          )}
          {flow?.step === "codes" && <BackupCodes codes={flow.backupCodes} onDone={() => close(true)} />}
          {flow?.step === "regenerate-password" && (
            <PasswordStep
              title={t("regenerateTitle")}
              description={t("regenerateDescription")}
              submit={t("regenerate")}
              action={async (password) => {
                const { data, error } = await authClient.twoFactor.generateBackupCodes({ password });
                if (data) setFlow({ step: "codes", backupCodes: data.backupCodes });
                return error;
              }}
            />
          )}
          {flow?.step === "disable-password" && (
            <PasswordStep
              title={t("disableTitle")}
              description={t("disableDescription")}
              submit={t("disable")}
              destructive
              action={async (password) => {
                const { error } = await authClient.twoFactor.disable({ password });
                if (!error) close(true);
                return error;
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </Section>
  );
}

/** What Better Auth answers with when it refuses: null when it went well. */
type AuthError = Awaited<ReturnType<typeof authClient.twoFactor.disable>>["error"];

/** Asks for the current password before a 2FA change. */
function PasswordStep({
  title,
  description,
  submit,
  destructive,
  action,
}: {
  title: string;
  description: string;
  submit: string;
  destructive?: boolean;
  action: (password: string) => Promise<AuthError>;
}) {
  const t = useTranslations("account.twoFactor");
  const common = useTranslations("common");
  const { pending, error, submit: run } = useSubmit();

  function onSubmit(form: FormData) {
    return run(async () => {
      const err = await action(String(form.get("password")));
      if (!err) return;
      if (err.code === "INVALID_PASSWORD") return t("wrongPassword");
      return err.status === 429 ? t("tooManyAttempts") : common("unexpectedError");
    });
  }

  return (
    <form onSubmit={submitHandler(onSubmit)} className="grid gap-6">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="2fa-password">{t("password")}</FieldLabel>
          <Input id="2fa-password" name="password" type="password" autoComplete="current-password" required autoFocus />
        </Field>
        <FormError message={error} />
      </FieldGroup>
      <DialogFooter>
        <BusyButton type="submit" variant={destructive ? "destructive" : "default"} pending={pending}>
          {submit}
        </BusyButton>
      </DialogFooter>
    </form>
  );
}

/** QR code for the authenticator app, the key to type in by hand, and a code to confirm. */
function ScanStep({ totpURI, onVerified }: { totpURI: string; onVerified: () => void }) {
  const t = useTranslations("account.twoFactor");
  const common = useTranslations("common");
  const { pending, error, submit } = useSubmit();
  const secret = useMemo(() => new URL(totpURI).searchParams.get("secret") ?? "", [totpURI]);
  // The QR library (~27 KB) is only needed in this step: loaded when it opens.
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void import("uqr").then(({ renderSVG }) => current && setQr(renderSVG(totpURI, { border: 1 })));
    return () => {
      current = false;
    };
  }, [totpURI]);

  function onSubmit(form: FormData) {
    const code = normalizeCode(form.get("code"));
    return submit(async () => {
      const { error } = await authClient.twoFactor.verifyTotp({ code });
      if (!error) return void onVerified();
      if (error.status === 429) return t("tooManyAttempts");
      return error.code === "INVALID_CODE" ? t("invalidCode") : common("unexpectedError");
    });
  }

  return (
    <form onSubmit={submitHandler(onSubmit)} className="grid gap-6">
      <DialogHeader>
        <DialogTitle>{t("scanTitle")}</DialogTitle>
        <DialogDescription>{t("scanDescription")}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col items-center gap-3">
        {/* Made from the otpauth:// URI on this device; nothing is sent elsewhere. As an image, so
            nothing in it can ever run as part of the page. */}
        {qr ? (
          // eslint-disable-next-line @next/next/no-img-element -- a data: URL, nothing to optimize
          <img alt={t("qrLabel")} src={`data:image/svg+xml;utf8,${encodeURIComponent(qr)}`} className="size-48 rounded-lg bg-white p-2" />
        ) : (
          <div className="size-48 rounded-lg bg-muted" aria-hidden />
        )}
        <details className="w-full text-sm">
          <summary className="cursor-pointer text-muted-foreground">{t("manual")}</summary>
          <code className="mt-2 block rounded-md bg-muted p-2 font-mono break-all select-all">{secret}</code>
        </details>
      </div>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="2fa-code">{t("code")}</FieldLabel>
          <Input id="2fa-code" name="code" autoComplete="one-time-code" inputMode="numeric" pattern={TOTP_PATTERN} required />
        </Field>
        <FormError message={error} />
      </FieldGroup>
      <DialogFooter>
        <BusyButton type="submit" pending={pending}>
          {t("confirm")}
        </BusyButton>
      </DialogFooter>
    </form>
  );
}

/** Backup codes, shown once: each works one time when the phone is not at hand. */
function BackupCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const t = useTranslations("account.twoFactor");
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const text = codes.join("\n");

  function download() {
    const url = URL.createObjectURL(new Blob([`${t("codesFileHeader")}\n\n${text}\n`], { type: "text/plain" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: `${PRODUCT_NAME.toLowerCase()}-backup-codes.txt` });
    // In the page for older Safari, and the URL stays long enough for the download to start.
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="grid gap-6">
      <DialogHeader>
        <DialogTitle>{t("codesTitle")}</DialogTitle>
        <DialogDescription>{t("codesDescription")}</DialogDescription>
      </DialogHeader>
      <ul className="grid grid-cols-2 gap-2 rounded-lg bg-muted p-4 font-mono text-sm">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            // Not available without https or when the browser says no: the codes stay on screen.
            const written = await navigator.clipboard?.writeText(text).then(
              () => true,
              () => false,
            );
            setCopyFailed(!written);
            if (!written) return;
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          <CopyIcon />
          {t(copied ? "copied" : "copy")}
        </Button>
        <Button variant="outline" size="sm" onClick={download}>
          <DownloadIcon />
          {t("download")}
        </Button>
      </div>
      {copyFailed && (
        <p role="alert" className="text-sm text-destructive">
          {t("copyFailed")}
        </p>
      )}
      <DialogFooter>
        <Button onClick={onDone}>{t("codesDone")}</Button>
      </DialogFooter>
    </div>
  );
}
