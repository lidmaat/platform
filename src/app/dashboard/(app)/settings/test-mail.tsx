"use client";

import { MailIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Section, StatusAlert, type Status } from "@/components/dashboard/page-parts";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/api-client";

/** Sends a test mail to yourself, to check the SMTP settings of this instance. */
export function TestMail({ email }: { email: string }) {
  const t = useTranslations("settings.mail");
  const common = useTranslations("common");
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);

  async function send() {
    setPending(true);
    setStatus(null);
    const result = await apiRequest("POST", "/mail/test");
    setPending(false);
    setStatus(result.ok ? { ok: true, text: t("sent", { email }) } : { ok: false, text: common("unexpectedError") });
  }

  return (
    <Section title={t("title")} description={t("description")}>
      <div className="space-y-4">
        <Button variant="outline" onClick={send} disabled={pending}>
          <MailIcon />
          {t("send")}
        </Button>
        <StatusAlert status={status} />
      </div>
    </Section>
  );
}
