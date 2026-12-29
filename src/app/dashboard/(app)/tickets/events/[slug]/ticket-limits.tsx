"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { IconButton } from "@/components/dashboard/crud";
import { FormError, SaveBar, Section } from "@/components/dashboard/page-parts";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/api-client";
import { submitHandler, useApiAction } from "@/lib/forms";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import type { TicketLimit } from "@/modules/events";

type Row = { key: number; max: string; types: string[] };

/** The maximums per date that ticket types share. Saved all at once. */
export function TicketLimits({
  eventId,
  limits,
  types,
}: {
  eventId: string;
  limits: TicketLimit[];
  types: { id: string; name: string }[];
}) {
  const t = useTranslations("events.limits");
  const { run, fail, pending, error } = useApiAction();
  const [rows, setRows] = useState<Row[]>(() =>
    limits.map((l, key) => ({ key, max: String(l.maxPerPerformance), types: l.ticketTypeIds })),
  );
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);
  const change = (next: Row[]) => {
    setSaved(false);
    setDirty(true);
    setRows(next);
  };
  const edit = (key: number, patch: Partial<Row>) => change(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  async function save() {
    // A type deleted since the page opened has no box to untick.
    const limits = rows.map((r) => ({
      maxPerPerformance: Number(r.max),
      ticketTypeIds: r.types.filter((id) => types.some((type) => type.id === id)),
    }));
    if (limits.some((l) => !(l.maxPerPerformance >= 1) || l.ticketTypeIds.length < 2)) return fail(t("incomplete"));
    // Before saving: what changes meanwhile is unsaved again.
    setDirty(false);
    if (!(await run(() => apiRequest("PUT", "/events/{id}/ticket-limits", { params: { id: eventId }, body: { limits } }))))
      return setDirty(true);
    setSaved(true);
  }

  return (
    <Section title={t("title")} description={t("description")}>
      <form onSubmit={submitHandler(save)} className="space-y-4">
        {rows.length === 0 && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
        {rows.map((r, i) => (
          <fieldset key={r.key} className="space-y-3 rounded-xl border p-4">
            <legend className="px-1 text-sm font-medium">{t("limit", { n: i + 1 })}</legend>
            <div className="flex items-end justify-between gap-3">
              <Field className="w-auto">
                <FieldLabel htmlFor={`limit-${r.key}`}>{t("max")}</FieldLabel>
                <Input
                  id={`limit-${r.key}`}
                  type="number"
                  min={1}
                  max={100000}
                  required
                  value={r.max}
                  onChange={(e) => edit(r.key, { max: e.target.value })}
                  className="w-32"
                />
              </Field>
              <IconButton
                icon={<Trash2Icon />}
                label={t("remove", { n: i + 1 })}
                onClick={() => change(rows.filter((x) => x.key !== r.key))}
              />
            </div>
            <div role="group" aria-label={t("types")} className="space-y-2">
              <p className="text-sm font-medium">{t("types")}</p>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {types.map((type) => (
                  <label key={type.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={r.types.includes(type.id)}
                      onChange={(e) =>
                        edit(r.key, { types: e.target.checked ? [...r.types, type.id] : r.types.filter((id) => id !== type.id) })
                      }
                      className="size-4"
                    />
                    {type.name}
                  </label>
                ))}
              </div>
            </div>
          </fieldset>
        ))}
        <Button
          type="button"
          variant="outline"
          onClick={() => change([...rows, { key: Math.max(-1, ...rows.map((r) => r.key)) + 1, max: "", types: [] }])}
        >
          <PlusIcon />
          {t("add")}
        </Button>
        <FormError message={error} />
        <SaveBar pending={pending} status={saved ? { ok: true, text: t("saved") } : null} label={t("save")} />
      </form>
    </Section>
  );
}
