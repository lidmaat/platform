"use client";

import { Loader2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactElement, type ReactNode, type RefObject, useRef, useState } from "react";
import { FormError } from "@/components/dashboard/page-parts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MAX_TITLE_LENGTH } from "@/core/constants";
import { LOCALE_NAMES, type Locale } from "@/core/locale";
import type { LocalizedText } from "@/core/text";
import type { ApiResult } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { type ErrorFields, errorId, invalidProps, submitHandler, useApiAction } from "@/lib/forms";

// The pieces the admin lists share: a form in a dialog, a confirmation, a table, an icon button
// and an empty state. A list adds only what is its own: columns, fields and API calls.

/** `run` of `useApiAction`: calls the API and tells whether it worked. */
export type Run = (call: () => Promise<ApiResult<unknown>>) => Promise<boolean>;

/** Shows an error found before calling the API: at a field, or (no field) for the whole form. */
export type Fail = (text: string, field?: string | null) => void;

function Spinner({ busy }: { busy: boolean }) {
  return busy && <Loader2Icon className="animate-spin" aria-hidden />;
}

/**
 * A form in a dialog, for adding or editing. Give it a `trigger` and it opens itself, or
 * `open` and `onOpenChange` to open it from elsewhere (one edit dialog for a whole list).
 * `onSubmit` reads the form and calls the API through `run`; true closes the dialog. The form
 * starts afresh on every open, and the dialog cannot be closed while a call is busy.
 */
export function FormDialog({
  trigger,
  open: controlledOpen,
  onOpenChange,
  title,
  description,
  submitLabel,
  fields,
  className,
  onSubmit,
  children,
}: {
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description?: string;
  submitLabel: string;
  /** Which form field each API error belongs to (see `useApiAction`). */
  fields?: ErrorFields;
  /** Added to the dialog's classes, e.g. to let a long form scroll. */
  className?: string;
  /** `fail` shows an error found before calling the API, at a field or for the whole form. */
  onSubmit: (form: FormData, run: Run, fail: Fail) => Promise<boolean>;
  children: (form: { errorFor: (field: string) => string | null }) => ReactNode;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = controlledOpen ?? ownOpen;
  const { run, fail, pending, error, errorFor, clearError } = useApiAction({ fields });
  // A new key per open remounts the form, so nothing typed or shown last time is left.
  const [opens, setOpens] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setOpens((n) => n + 1);
      clearError();
    }
  }

  function setOpen(next: boolean) {
    if (!next && pending) return;
    setOwnOpen(next);
    onOpenChange?.(next);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger && <DialogTrigger render={trigger} />}
      <DialogContent className={cn("sm:max-w-lg", className)}>
        <form
          key={opens}
          onSubmit={submitHandler(async (form) => (await onSubmit(form, run, fail)) && setOpen(false))}
          className="grid gap-6"
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          {children({ errorFor })}
          <FormError message={error} />
          <DialogFooter>
            <Button type="submit" disabled={pending} aria-busy={pending}>
              <Spinner busy={pending} />
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A name in each of the organization's languages (fields `name-nl`, …); required in the first, the default one. */
export function LocalizedNameFields({
  id,
  ordered,
  value,
  label,
  optional,
  placeholder,
  errorFor,
  autoFocus = true,
}: {
  id: (field: string) => string;
  ordered: Locale[];
  value?: LocalizedText;
  label: (language: string) => string;
  optional: string;
  placeholder: string;
  errorFor: (field: string) => string | null;
  /** Off on a page with more above it: the focus would scroll there. */
  autoFocus?: boolean;
}) {
  return ordered.map((locale, i) => {
    const name = `name-${locale}`;
    const error = errorFor(name);
    return (
      <Field key={locale} data-invalid={!!error || undefined}>
        <FieldLabel htmlFor={id(name)}>
          {label(LOCALE_NAMES[locale])}
          {i > 0 && <span className="font-normal text-muted-foreground"> ({optional})</span>}
        </FieldLabel>
        <Input
          id={id(name)}
          name={name}
          lang={locale}
          defaultValue={value?.[locale] ?? ""}
          placeholder={i === 0 ? placeholder : undefined}
          required={i === 0}
          maxLength={MAX_TITLE_LENGTH}
          autoFocus={autoFocus && i === 0}
          {...invalidProps(id(name), error)}
        />
        <FieldError id={errorId(id(name))}>{error}</FieldError>
      </Field>
    );
  });
}

/**
 * The state of a confirmation: `ask(thing)` opens it, `props` go to `<ConfirmDialog>`.
 * `call` is the API call to confirm for that thing.
 */
export function useConfirm<T>(call: (target: T) => Promise<ApiResult<unknown>>) {
  const { run, pending, error, clearError } = useApiAction();
  const [target, setTarget] = useState<T | null>(null);

  return {
    ask(next: T) {
      clearError();
      setTarget(next);
    },
    target,
    props: {
      open: target !== null,
      pending,
      error,
      onCancel: () => setTarget(null),
      onConfirm: async () => {
        if (target !== null && (await run(() => call(target)))) setTarget(null);
      },
    },
  };
}

/**
 * Asks for confirmation of something that cannot be undone. The error of the call is shown
 * in the dialog. On success the dialog closes and focus goes to `returnFocus`, because the
 * row that held the button is gone or changed.
 */
export function ConfirmDialog({
  open,
  pending,
  error,
  onCancel,
  onConfirm,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive = true,
  returnFocus,
}: ReturnType<typeof useConfirm>["props"] & {
  title: string;
  description: string;
  confirmLabel: string;
  /** The cancel button; "Cancel" unless that could be mistaken for the action itself. */
  cancelLabel?: string;
  /** False for a confirmation that is not about losing something. */
  destructive?: boolean;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const t = useTranslations("common");
  // After cancelling, the focus goes back to the button that asked, by itself.
  const confirmed = useRef(false);
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (next || pending) return;
        confirmed.current = false;
        onCancel();
      }}
      onOpenChangeComplete={(isOpen) => !isOpen && confirmed.current && returnFocus?.current?.focus()}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <FormError message={error} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{cancelLabel ?? t("cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? "destructive" : "default"}
            disabled={pending}
            aria-busy={pending}
            onClick={() => {
              confirmed.current = true;
              return onConfirm();
            }}
          >
            <Spinner busy={pending} />
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export type Column<T> = { head: ReactNode; cell: (row: T) => ReactNode; className?: string };

/**
 * A table of rows. The first column names the row (`th scope="row"`); `caption` is for screen
 * readers only. With no rows it shows `empty` instead.
 */
export function DataTable<T>({
  rows,
  rowKey,
  columns,
  caption,
  empty,
  rowClassName,
}: {
  rows: T[];
  rowKey: (row: T) => string;
  columns: Column<T>[];
  caption: string;
  empty: ReactNode;
  rowClassName?: (row: T) => string | undefined;
}) {
  if (rows.length === 0) return <>{empty}</>;
  return (
    <Table>
      <caption className="sr-only">{caption}</caption>
      <TableHeader>
        <TableRow>
          {columns.map((column, i) => (
            <TableHead key={i} className={column.className}>
              {column.head}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={rowKey(row)} className={rowClassName?.(row)}>
            {columns.map((column, i) =>
              i === 0 ? (
                <TableHead key={i} scope="row" className={cn("h-auto p-2 max-sm:whitespace-normal", column.className)}>
                  {column.cell(row)}
                </TableHead>
              ) : (
                <TableCell key={i} className={column.className}>
                  {column.cell(row)}
                </TableCell>
              ),
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** An icon-only button: the label is its accessible name and its tooltip, `subject` the row it is for. */
export function IconButton({
  icon,
  label,
  subject,
  onClick,
  disabled,
}: {
  icon: ReactNode;
  label: string;
  subject?: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button variant="ghost" size="icon" aria-label={subject ? `${label}: ${subject}` : label} disabled={disabled} onClick={onClick} />
        }
      >
        {icon}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** What a list says when it has no rows, optionally with the action that adds the first. */
export function EmptyState({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <div className="space-y-3">
      <p className="text-muted-foreground">{text}</p>
      {action}
    </div>
  );
}
