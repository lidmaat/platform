"use client";

import { SparklesIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { BusyButton } from "@/components/common/busy-button";

/** At most this many seats in one go: a larger party uses the plan, or asks the organization. */
const MAX_FIND = 10;

/** What `onFind` came back with: the dialog closes on "found" and "error" (the page says what went wrong), stays open on "none" so the buyer can try again. */
export type FindResult = "found" | "none" | "error";

/**
 * "Choose seats for me" (design doc 05 §3): seats without the plan (WCAG 2.4.5), for a screen reader, a small
 * screen, or a buyer who just wants good seats. A button on the plan opens this dialog; the picker
 * finds the seats (src/seating/best.ts) and asks the server.
 */
export function SeatFinder({
  zones,
  pending,
  onFind,
}: {
  /** The zones to choose from, with their name as the buyer reads it; none = no choice of zone. */
  zones: { key: string; name: string }[];
  pending: boolean;
  onFind: (count: number, zone: string | null) => Promise<FindResult>;
}) {
  const t = useTranslations("public.cart.find");
  const id = useId();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(2);
  const [zone, setZone] = useState("");
  const [none, setNone] = useState(false);

  async function submit() {
    const result = await onFind(count, zone || null);
    if (result === "none") setNone(true);
    else setOpen(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setNone(false);
      }}
    >
      <DialogTrigger
        render={
          <Button type="button" variant="outline" size="sm" className="bg-background/90 shadow-sm">
            <SparklesIcon />
            {t("title")}
          </Button>
        }
      />
      <DialogContent>
        <form
          className="grid gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>
          <FieldGroup className="flex flex-wrap items-end gap-3">
            <Field>
              <FieldLabel htmlFor={`${id}-count`}>{t("count")}</FieldLabel>
              <NativeSelect
                id={`${id}-count`}
                value={count}
                onChange={(e) => {
                  setCount(Number(e.target.value));
                  setNone(false);
                }}
              >
                {Array.from({ length: MAX_FIND }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {zones.length > 1 && (
              <Field>
                <FieldLabel htmlFor={`${id}-zone`}>{t("zone")}</FieldLabel>
                <NativeSelect
                  id={`${id}-zone`}
                  value={zone}
                  onChange={(e) => {
                    setZone(e.target.value);
                    setNone(false);
                  }}
                >
                  <option value="">{t("anyZone")}</option>
                  {zones.map((z) => (
                    <option key={z.key} value={z.key}>
                      {z.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            )}
            {none && (
              <p role="alert" className="text-sm text-destructive">
                {t("none", { count })}
              </p>
            )}
          </FieldGroup>
          <DialogFooter>
            <BusyButton type="submit" pending={pending}>
              {t("submit")}
            </BusyButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
