"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_ATTENDEE_NAME_LENGTH } from "@/core/orders";
import { apiRequest } from "@/lib/api-client";
import { submitHandler, useProblemText, useSubmit } from "@/lib/forms";
import { BusyButton } from "@/components/common/busy-button";

/** The name on a ticket, for a buyer who may change it (someone else is coming). */
export function RenameTicket({ token, code, name }: { token: string; code: string; name: string }) {
  const t = useTranslations("public.order");
  const router = useRouter();
  const problemText = useProblemText();
  const { pending, error, submit } = useSubmit();
  const [open, setOpen] = useState(false);
  // The form that had the focus goes: it returns to the button.
  const [closed, setClosed] = useState(false);
  const close = () => {
    setOpen(false);
    setClosed(true);
  };
  if (!open)
    return (
      <Button
        type="button"
        variant="link"
        className="h-auto p-0"
        autoFocus={closed}
        onClick={() => setOpen(true)}
        aria-label={t("renameOf", { name })}
      >
        {t("rename")}
      </Button>
    );
  return (
    <form
      className="space-y-2"
      onSubmit={submitHandler((form) =>
        submit(async () => {
          const result = await apiRequest("PUT", "/orders/{token}/tickets/{code}/name", {
            params: { token, code },
            body: { name: String(form.get("name") ?? "") },
          });
          if (!result.ok) return problemText(result.problem);
          close();
          router.refresh();
        }),
      )}
    >
      <Input
        name="name"
        aria-label={t("ticketName")}
        defaultValue={name}
        required
        maxLength={MAX_ATTENDEE_NAME_LENGTH}
        autoComplete="off"
        autoFocus
      />
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <BusyButton type="submit" size="sm" pending={pending}>
          {t("renameSave")}
        </BusyButton>
        <BusyButton type="button" size="sm" variant="outline" pending={pending} onClick={close}>
          {t("renameCancel")}
        </BusyButton>
      </div>
    </form>
  );
}
