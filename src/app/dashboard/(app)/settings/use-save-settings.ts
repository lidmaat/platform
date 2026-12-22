import { useTranslations } from "next-intl";
import type { Status } from "@/components/dashboard/page-parts";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { apiRequest, settle } from "@/lib/api-client";
import { useProblemText } from "@/lib/forms";

/**
 * Saves part of the organization settings (PATCH /api/v1/settings). Keeps a status line and
 * the invalid fields, so each form can show the error next to the field.
 *
 * Not built on useApiAction on purpose: that one shows no message after a success and marks
 * one field per error, while a settings form says "Saved" and marks every invalid field.
 */
export function useSaveSettings() {
  const t = useTranslations("settings");
  const common = useTranslations("common");
  const problemText = useProblemText();
  const router = useRouter();
  const [calling, setCalling] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [status, setStatus] = useState<Status | null>(null);
  const [invalid, setInvalid] = useState<string[]>([]);

  async function save(patch: object): Promise<boolean> {
    setCalling(true);
    setStatus(null);
    setInvalid([]);
    const result = await settle(() => apiRequest("PATCH", "/settings", { body: patch })).finally(() => setCalling(false));
    if (result.ok) {
      setStatus({ ok: true, text: t("saved") });
      startRefresh(() => router.refresh());
      return true;
    }
    const { code, errors } = result.problem;
    if (code === "invalid_request" && errors?.length) {
      setInvalid(errors.map((e) => e.path));
      setStatus({ ok: false, text: t("invalid") });
    } else setStatus({ ok: false, text: problemText(result.problem) });
    return false;
  }

  return {
    save,
    pending: calling || refreshing,
    status,
    /** The message under an invalid field, if any. */
    errorFor: (field: string) => (invalid.includes(field) ? common("fieldInvalid") : null),
  };
}
