"use client";

import { FileUpIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { ConfirmDialog, DataTable, EmptyState, FormDialog, IconButton, type Run, useConfirm } from "@/components/dashboard/crud";
import { Section } from "@/components/dashboard/page-parts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MAX_NAME_LENGTH, ROUTES } from "@/core/constants";
import type { FieldProblem, Problem } from "@/core/errors";
import { type ApiResult, apiRequest } from "@/lib/api-client";
import { tableLink } from "@/lib/utils";
import { useApiAction } from "@/lib/forms";
import type { SeatingPlanSummary } from "@/modules/venues";

const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

/** Where in the file an import problem is (the `path` of the problem is this, as JSON). */
type ImportPlace = { row?: number; column?: number; cell?: string; table?: string };

function readPlace(path: string): ImportPlace {
  try {
    return JSON.parse(path) as ImportPlace;
  } catch {
    return {};
  }
}

function PlanNameField({ plan }: { plan?: SeatingPlanSummary }) {
  const t = useTranslations("seatingPlans");
  return (
    <div className="space-y-2">
      <Label htmlFor="plan-name">{t("name")}</Label>
      <Input
        id="plan-name"
        name="name"
        required
        maxLength={MAX_NAME_LENGTH}
        autoFocus
        defaultValue={plan?.name ?? ""}
        placeholder={t("namePlaceholder")}
      />
    </div>
  );
}

/** The venue's seating plans: open, rename, delete, add empty or import. */
export function SeatingPlanList({ venueId, archived, plans }: { venueId: string; archived: boolean; plans: SeatingPlanSummary[] }) {
  const t = useTranslations("seatingPlans");
  const format = useFormatter();
  const router = useRouter();
  const file = useRef<HTMLInputElement>(null);
  const focusAfterDelete = useRef<HTMLDivElement>(null);
  const importing = useApiAction();
  const remove = useConfirm((plan: SeatingPlanSummary) => apiRequest("DELETE", "/seating-plans/{id}", { params: { id: plan.id } }));
  // The plan stays set while the dialog closes, so its name does not empty out on the way.
  const [renaming, setRenaming] = useState<SeatingPlanSummary>();
  const [renameOpen, setRenameOpen] = useState(false);
  const [importProblems, setImportProblems] = useState<string[]>([]);

  /** Runs a call that makes a plan, then opens that plan. `problem` gets the error, if any. */
  async function openNew(run: Run, call: () => Promise<ApiResult<{ id: string }>>, got?: { problem?: Problem }) {
    let id = "";
    const ok = await run(async () => {
      const result = await call();
      if (result.ok) id = result.data.id;
      else if (got) got.problem = result.problem;
      return result;
    });
    if (ok) router.push(ROUTES.seatingPlan(id));
    return ok;
  }

  async function importFile(chosen: File) {
    importing.clearError();
    setImportProblems([]);
    if (chosen.size > MAX_IMPORT_BYTES) {
      setImportProblems([t("importTooLarge")]);
      return;
    }
    let data: unknown;
    try {
      data = JSON.parse(await chosen.text());
    } catch {
      setImportProblems([t("importNotJson")]);
      return;
    }
    const got: { problem?: Problem } = {};
    await openNew(
      importing.run,
      () => apiRequest("POST", "/venues/{id}/seating-plans/import", { params: { id: venueId }, body: { format: "grid-v1", data } }),
      got,
    );
    // Turned into text here, not inside the call: a problem with the text must not look like a network error.
    if (got.problem?.code === "import_failed") setImportProblems((got.problem.errors ?? []).map(importProblemText));
  }

  function importProblemText({ path, message }: FieldProblem) {
    const at = readPlace(path);
    return t(`importProblems.${message}` as "importProblems.unknown_cell", {
      row: at.row ?? 0,
      column: at.column ?? 0,
      cell: at.cell ?? "",
      table: at.table ?? "",
    });
  }

  return (
    <Section title={t("title")} description={t("description")}>
      <div ref={focusAfterDelete} tabIndex={-1} className="space-y-4 outline-none">
        {importing.error && (
          <Alert variant="destructive">
            <AlertDescription>
              {importing.error}
              {importProblems.length > 0 && (
                <ul className="mt-2 list-disc pl-5">
                  {importProblems.map((problem, i) => (
                    <li key={`${i}-${problem}`}>{problem}</li>
                  ))}
                </ul>
              )}
            </AlertDescription>
          </Alert>
        )}
        {!importing.error && importProblems.length > 0 && (
          <Alert variant="destructive">
            <AlertDescription>{importProblems.join(" ")}</AlertDescription>
          </Alert>
        )}
        <DataTable
          rows={plans}
          rowKey={(plan) => plan.id}
          caption={t("title")}
          empty={<EmptyState text={t("empty")} />}
          columns={[
            {
              head: t("name"),
              cell: (plan) => (
                <Link href={ROUTES.seatingPlan(plan.id)} className={tableLink}>
                  {plan.name}
                </Link>
              ),
            },
            { head: t("seats"), className: "w-28 text-right tabular-nums", cell: (plan) => plan.seatCount },
            {
              head: t("updated"),
              className: "w-48 tabular-nums",
              cell: (plan) => format.dateTime(plan.updatedAt, { dateStyle: "medium", timeStyle: "short" }),
            },
            {
              head: <span className="sr-only">{t("actions")}</span>,
              className: "w-24 text-right",
              cell: (plan) => (
                <div className="flex justify-end gap-1">
                  <IconButton
                    icon={<PencilIcon />}
                    label={t("rename")}
                    subject={plan.name}
                    onClick={() => {
                      setRenaming(plan);
                      setRenameOpen(true);
                    }}
                  />
                  <IconButton icon={<Trash2Icon />} label={t("delete")} subject={plan.name} onClick={() => remove.ask(plan)} />
                </div>
              ),
            },
          ]}
        />
        {!archived && (
          <div className="flex flex-wrap gap-2">
            <FormDialog
              trigger={
                <Button variant="outline" disabled={importing.pending}>
                  <PlusIcon />
                  {t("create")}
                </Button>
              }
              title={t("createTitle")}
              submitLabel={t("save")}
              onSubmit={(form, run) =>
                openNew(run, () =>
                  apiRequest("POST", "/venues/{id}/seating-plans", {
                    params: { id: venueId },
                    body: { name: String(form.get("name") ?? "").trim() },
                  }),
                )
              }
            >
              {() => <PlanNameField />}
            </FormDialog>
            <Button variant="outline" disabled={importing.pending} onClick={() => file.current?.click()}>
              <FileUpIcon />
              {t("import")}
            </Button>
            <input
              ref={file}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                e.target.value = "";
                if (chosen) void importFile(chosen);
              }}
            />
          </div>
        )}
        {!archived && <p className="text-sm text-muted-foreground">{t("importHint")}</p>}
      </div>

      <FormDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        title={t("renameTitle")}
        submitLabel={t("save")}
        onSubmit={(form, run) =>
          run(() =>
            apiRequest("PATCH", "/seating-plans/{id}", {
              params: { id: renaming?.id ?? "" },
              body: { name: String(form.get("name") ?? "").trim() },
            }),
          )
        }
      >
        {() => <PlanNameField plan={renaming} />}
      </FormDialog>

      <ConfirmDialog
        {...remove.props}
        title={t("deleteTitle", { name: remove.target?.name ?? "" })}
        description={t("deleteDescription")}
        confirmLabel={t("delete")}
        returnFocus={focusAfterDelete}
      />
    </Section>
  );
}
