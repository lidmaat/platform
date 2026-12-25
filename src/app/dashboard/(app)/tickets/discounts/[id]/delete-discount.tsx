"use client";

import { Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { ConfirmDialog, useConfirm } from "@/components/dashboard/crud";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/core/constants";
import { apiRequest } from "@/lib/api-client";

export function DeleteDiscount({ id, name }: { id: string; name: string }) {
  const t = useTranslations("discounts");
  const router = useRouter();
  const remove = useConfirm(async () => {
    const result = await apiRequest("DELETE", "/discounts/{id}", { params: { id } });
    if (result.ok) router.push(ROUTES.discounts);
    return result;
  });
  return (
    <>
      <Button variant="ghost" onClick={() => remove.ask(id)}>
        <Trash2Icon />
        {t("delete")}
      </Button>
      <ConfirmDialog {...remove.props} title={t("deleteTitle", { name })} description={t("deleteDescription")} confirmLabel={t("delete")} />
    </>
  );
}
