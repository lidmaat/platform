"use client";

import { Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfirmDialog, IconButton, useConfirm } from "@/components/dashboard/crud";
import { apiRequest } from "@/lib/api-client";

export function RemoveWaiting({ id, name }: { id: string; name: string }) {
  const t = useTranslations("events.waitingList");
  const remove = useConfirm((entry: string) => apiRequest("DELETE", "/waiting-list-entries/{id}", { params: { id: entry } }));
  return (
    <>
      <IconButton icon={<Trash2Icon />} label={t("remove")} subject={name} onClick={() => remove.ask(id)} />
      <ConfirmDialog {...remove.props} title={t("removeTitle", { name })} description={t("removeDescription")} confirmLabel={t("remove")} />
    </>
  );
}
