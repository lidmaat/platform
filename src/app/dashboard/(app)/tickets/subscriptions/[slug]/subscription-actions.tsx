"use client";

import { LockIcon, RocketIcon, Trash2Icon, Undo2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { ConfirmDialog, useConfirm } from "@/components/dashboard/crud";
import { FormError } from "@/components/dashboard/page-parts";
import { Badge } from "@/components/ui/badge";
import { ROUTES } from "@/core/constants";
import type { SubscriptionStatus } from "@/core/subscriptions";
import { apiRequest } from "@/lib/api-client";
import { useApiAction } from "@/lib/forms";
import { BusyButton } from "@/components/common/busy-button";

/** The status of a subscription, and what can be done with it from there. */
export function SubscriptionActions({
  id,
  name,
  status,
  locked,
  mayManage,
}: {
  id: string;
  name: string;
  status: SubscriptionStatus;
  /** Ordered or held: no way back to a draft, and not deleted. */
  locked: boolean;
  mayManage: boolean;
}) {
  const t = useTranslations("subscriptions");
  const router = useRouter();
  const { run, pending, error } = useApiAction();
  const remove = useConfirm(async () => {
    const result = await apiRequest("DELETE", "/subscriptions/{id}", { params: { id } });
    if (result.ok) router.push(ROUTES.subscriptions);
    return result;
  });
  const change = (to: SubscriptionStatus) =>
    run(() => apiRequest("PATCH", "/subscriptions/{id}", { params: { id }, body: { status: to } }));

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span role="status">
          <Badge variant={status === "published" ? "default" : "outline"}>{t(`status.${status}`)}</Badge>
        </span>
        {mayManage && status !== "published" && (
          <BusyButton pending={pending} onClick={() => void change("published")}>
            <RocketIcon />
            {t(status === "draft" ? "publish" : "reopen")}
          </BusyButton>
        )}
        {mayManage && status === "published" && (
          <BusyButton variant="outline" pending={pending} onClick={() => void change("closed")}>
            <LockIcon />
            {t("close")}
          </BusyButton>
        )}
        {mayManage && status !== "draft" && !locked && (
          <BusyButton variant="ghost" pending={pending} onClick={() => void change("draft")}>
            <Undo2Icon />
            {t("toDraft")}
          </BusyButton>
        )}
        {mayManage && !locked && (
          <BusyButton variant="ghost" pending={pending} onClick={() => remove.ask(id)}>
            <Trash2Icon />
            {t("delete")}
          </BusyButton>
        )}
      </div>
      <FormError message={error} />
      <ConfirmDialog {...remove.props} title={t("deleteTitle", { name })} description={t("deleteDescription")} confirmLabel={t("delete")} />
    </div>
  );
}
