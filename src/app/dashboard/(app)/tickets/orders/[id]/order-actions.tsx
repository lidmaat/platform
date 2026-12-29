"use client";

import { EyeIcon, MailIcon, Undo2Icon, XCircleIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ConfirmDialog, FormDialog, useConfirm } from "@/components/dashboard/crud";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { centsToInput, CURRENCY, parseEuros } from "@/core/money";
import { MAX_ATTENDEE_NAME_LENGTH } from "@/core/orders";
import { apiRequest } from "@/lib/api-client";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { useApiAction, useRequestId } from "@/lib/forms";
import { BusyButton } from "@/components/common/busy-button";

// What staff can do with an order. The server decides again whether each is allowed.

/** A ticket, a whole family ticket or an extra. */
export type CancellableItem = {
  id: string;
  ticketIds: string[];
  extraItemIds: string[];
  label: string;
  detail: string;
  priceCents: number;
};

/**
 * Cancelling the order, or some of its tickets and extras (a confirmed order). Money that was already paid back at the provider
 * can be recorded in the same step; the amount follows the chosen tickets until someone types their own.
 */
export function CancelOrder({
  id,
  number,
  items,
  paidLeftCents,
  refundableCents,
  canRefundViaProvider,
}: {
  id: string;
  number: string;
  /** What is still valid; nothing for an order that waits for payment. */
  items: CancellableItem[];
  /** Paid and not yet paid back, over all payments. */
  paidLeftCents: number;
  /** What could go back already before cancelling anything (paid twice). */
  refundableCents: number;
  /** A payment of the order is with a provider that Lidmaat can pay back through. */
  canRefundViaProvider: boolean;
}) {
  const t = useTranslations("orders.detail");
  const format = useFormatter();
  return (
    <FormDialog
      trigger={
        <Button type="button" variant="destructive">
          <XCircleIcon />
          {t("cancelOrder")}
        </Button>
      }
      title={t("cancelTitle", { number })}
      description={items.length > 0 ? t("cancelBodyTickets") : t("cancelBody")}
      submitLabel={t("cancelConfirm")}
      fields={{ ticketIds: "tickets", amountCents: "amount", reason: "reason" }}
      onSubmit={async (form, run, fail) => {
        const chosen = form.getAll("ticket").map(String);
        if (items.length > 0 && chosen.length === 0) {
          fail(t("cancelNoTickets"), "tickets");
          return false;
        }
        const whole = chosen.length === items.length;
        let refund: { amountCents: number; reason: string | null; viaProvider: boolean } | undefined;
        const mode = String(form.get("refundMode") ?? "later");
        if (mode === "provider" || mode === "manual") {
          const most = maxRefund(items, chosen, paidLeftCents, refundableCents);
          const amountCents = parseEuros(String(form.get("amount") ?? ""));
          if (amountCents === null || amountCents < 1 || amountCents > most) {
            fail(t("refundAmountInvalid", { max: format.number(most / 100, { style: "currency", currency: CURRENCY }) }), "amount");
            return false;
          }
          refund = { amountCents, reason: String(form.get("reason") ?? "").trim() || null, viaProvider: mode === "provider" };
        }
        return run(() =>
          apiRequest("POST", "/orders/{id}/cancel", {
            params: { id },
            body: {
              ...(whole
                ? {}
                : {
                    ticketIds: items.flatMap((i) => (chosen.includes(i.id) ? i.ticketIds : [])),
                    extraItemIds: items.flatMap((i) => (chosen.includes(i.id) ? i.extraItemIds : [])),
                  }),
              ...(refund && { refund }),
            },
          }),
        );
      }}
    >
      {({ errorFor }) => (
        <CancelFields
          items={items}
          paidLeftCents={paidLeftCents}
          refundableCents={refundableCents}
          canRefundViaProvider={canRefundViaProvider}
          errorFor={errorFor}
        />
      )}
    </FormDialog>
  );
}

/** The most that can be recorded as paid back once the chosen tickets are cancelled. */
function maxRefund(items: CancellableItem[], chosen: string[], paidLeftCents: number, refundableCents: number): number {
  if (chosen.length === items.length) return paidLeftCents;
  const value = items.filter((tk) => chosen.includes(tk.id)).reduce((sum, tk) => sum + tk.priceCents, 0);
  return Math.min(paidLeftCents, refundableCents + value);
}

function CancelFields({
  items,
  paidLeftCents,
  refundableCents,
  canRefundViaProvider,
  errorFor,
}: {
  items: CancellableItem[];
  paidLeftCents: number;
  refundableCents: number;
  canRefundViaProvider: boolean;
  errorFor: (field: string) => string | null;
}) {
  const t = useTranslations("orders.detail");
  const format = useFormatter();
  const [chosen, setChosen] = useState(() => items.map((tk) => tk.id));
  // Money that was paid goes back: through the provider when that is possible, so nobody has to remember it.
  const [mode, setMode] = useState<"provider" | "manual" | "later">(canRefundViaProvider ? "provider" : "later");
  const [amount, setAmount] = useState<string | null>(null);
  const most = maxRefund(items, chosen, paidLeftCents, refundableCents);
  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: CURRENCY });

  return (
    <FieldGroup>
      {items.length > 0 && (
        <fieldset className="space-y-2" aria-describedby={errorFor("tickets") ? "tickets-error" : undefined}>
          <legend className="mb-2 text-sm font-medium">{t("cancelWhich")}</legend>
          {items.map((tk) => (
            <label key={tk.id} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                name="ticket"
                value={tk.id}
                checked={chosen.includes(tk.id)}
                onChange={(e) => setChosen((now) => (e.target.checked ? [...now, tk.id] : now.filter((x) => x !== tk.id)))}
                className="mt-0.5"
              />
              <span className="flex-1">
                {tk.label}
                <span className="block text-muted-foreground">{tk.detail}</span>
              </span>
              <span className="tabular-nums">{euros(tk.priceCents)}</span>
            </label>
          ))}
          {errorFor("tickets") && (
            <p id="tickets-error" role="alert" className="text-sm text-destructive">
              {errorFor("tickets")}
            </p>
          )}
        </fieldset>
      )}
      {paidLeftCents > 0 && (
        <div className="space-y-3 rounded-lg border p-3">
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">{t("cancelRefundLegend")}</legend>
            {(["provider", "manual", "later"] as const)
              .filter((m) => m !== "provider" || canRefundViaProvider)
              .map((m) => (
                <label key={m} className="flex items-start gap-2 text-sm">
                  <input type="radio" name="refundMode" value={m} checked={mode === m} onChange={() => setMode(m)} className="mt-0.5" />
                  <span>
                    {t(`cancelRefundModes.${m}`)}
                    <span className="block text-muted-foreground">{t(`cancelRefundModesHint.${m}`)}</span>
                  </span>
                </label>
              ))}
          </fieldset>
          {mode !== "later" && (
            <>
              <Field>
                <FieldLabel htmlFor="amount">{t("refundAmount")}</FieldLabel>
                <Input
                  id="amount"
                  name="amount"
                  inputMode="decimal"
                  autoComplete="off"
                  value={amount ?? centsToInput(most)}
                  onChange={(e) => setAmount(e.target.value)}
                  aria-invalid={errorFor("amount") ? true : undefined}
                  aria-describedby="amount-hint"
                />
                <FieldDescription id="amount-hint" role={errorFor("amount") ? "alert" : undefined}>
                  {errorFor("amount") ?? t("refundAmountHint", { max: euros(most) })}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="reason">{t("refundReason")}</FieldLabel>
                <Input id="reason" name="reason" maxLength={500} autoComplete="off" />
              </Field>
            </>
          )}
        </div>
      )}
    </FieldGroup>
  );
}

export function ResendTickets({ id, defaultEmail }: { id: string; defaultEmail: string }) {
  const t = useTranslations("orders.detail");
  const [sentTo, setSentTo] = useState<string | null>(null);
  return (
    <>
      <FormDialog
        trigger={
          <Button type="button" variant="outline">
            <MailIcon />
            {t("resend")}
          </Button>
        }
        title={t("resendTitle")}
        description={t("resendDescription")}
        submitLabel={t("resendSend")}
        fields={{ to: "to" }}
        onSubmit={async (form, run) => {
          const to = String(form.get("to") ?? "").trim();
          const ok = await run(() => apiRequest("POST", "/orders/{id}/resend", { params: { id }, body: to ? { to } : {} }));
          if (ok) setSentTo(to || defaultEmail);
          return ok;
        }}
      >
        {({ errorFor }) => (
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="to">{t(defaultEmail ? "resendTo" : "resendToOnly")}</FieldLabel>
              <Input
                id="to"
                name="to"
                type="email"
                autoComplete="off"
                required={!defaultEmail}
                aria-invalid={errorFor("to") ? true : undefined}
              />
              {errorFor("to") && <FieldDescription role="alert">{errorFor("to")}</FieldDescription>}
            </Field>
          </FieldGroup>
        )}
      </FormDialog>
      {sentTo && (
        <Alert role="status" className="mt-2">
          <AlertDescription>{t("resendDone", { email: sentTo })}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

/**
 * Records money that went back to the buyer, at most `refundableCents`, which the field starts with.
 * When the payment's provider can refund through its own API (`canProviderRefund`), the dialog pays
 * back via the provider and records it in one step; otherwise the money was paid back outside Lidmaat
 * and only recorded here.
 */
export function RecordRefund({
  id,
  paymentId,
  refundableCents,
  canProviderRefund = false,
}: {
  id: string;
  paymentId: string;
  refundableCents: number;
  canProviderRefund?: boolean;
}) {
  const t = useTranslations("orders.detail");
  const format = useFormatter();
  const request = useRequestId();
  const max = format.number(refundableCents / 100, { style: "currency", currency: CURRENCY });
  return (
    <FormDialog
      trigger={
        <Button type="button" variant="outline" size="sm">
          <Undo2Icon />
          {canProviderRefund ? t("refundViaProvider") : t("refund")}
        </Button>
      }
      title={canProviderRefund ? t("refundViaProviderTitle") : t("refundTitle")}
      description={canProviderRefund ? t("refundViaProviderDescription") : t("refundDescription")}
      submitLabel={canProviderRefund ? t("refundViaProviderSave") : t("refundSave")}
      fields={{ amountCents: "amount", reason: "reason" }}
      onSubmit={async (form, run, fail) => {
        const amountCents = parseEuros(String(form.get("amount") ?? ""));
        if (amountCents === null || amountCents < 1 || amountCents > refundableCents) {
          fail(t("refundAmountInvalid", { max }), "amount");
          return false;
        }
        const reason = String(form.get("reason") ?? "").trim() || null;
        const body = { paymentId, amountCents, reason, viaProvider: canProviderRefund };
        return run(async () => {
          const result = await apiRequest("POST", "/orders/{id}/refunds", {
            params: { id },
            body: { ...body, requestId: request.of(body) },
          });
          // Paid back, or refused for good: the next one is another refund. Without an answer it is the same one.
          if (result.ok || result.problem.code === "payment_provider_error") request.renew();
          return result;
        });
      }}
    >
      {({ errorFor }) => (
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="amount">{t("refundAmount")}</FieldLabel>
            <Input
              id="amount"
              name="amount"
              inputMode="decimal"
              autoComplete="off"
              defaultValue={centsToInput(refundableCents)}
              aria-invalid={errorFor("amount") ? true : undefined}
              aria-describedby="amount-hint"
            />
            <FieldDescription id="amount-hint" role={errorFor("amount") ? "alert" : undefined}>
              {errorFor("amount") ?? t("refundAmountHint", { max })}
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="reason">{t("refundReason")}</FieldLabel>
            <Input id="reason" name="reason" maxLength={500} autoComplete="off" aria-invalid={errorFor("reason") ? true : undefined} />
            {errorFor("reason") && <FieldDescription role="alert">{errorFor("reason")}</FieldDescription>}
          </Field>
        </FieldGroup>
      )}
    </FormDialog>
  );
}

/** A late payment that a person has settled with the buyer: it stops being flagged, after a confirmation. */
export function ResolveAttention({ id }: { id: string }) {
  const t = useTranslations("orders.detail");
  const confirm = useConfirm((orderId: string) => apiRequest("POST", "/orders/{id}/resolve-attention", { params: { id: orderId } }));
  return (
    <>
      <Button type="button" variant="outline" onClick={() => confirm.ask(id)}>
        {t("attentionResolve")}
      </Button>
      <ConfirmDialog
        {...confirm.props}
        destructive={false}
        title={t("attentionResolveTitle")}
        description={t("attentionResolveBody")}
        confirmLabel={t("attentionResolveConfirm")}
      />
    </>
  );
}

/**
 * A refund through the provider that the provider has not answered about for a while (needsAttention): a person looks
 * in the provider's dashboard and says whether the money went back. Each answer asks for a confirmation first.
 */
export function SettleRefund({ id, refundId, amount }: { id: string; refundId: string; amount: string }) {
  const t = useTranslations("orders.detail");
  const settle = (target: string, outcome: "done" | "failed") =>
    apiRequest("POST", "/orders/{id}/refunds/{refundId}/settle", { params: { id, refundId: target }, body: { outcome } });
  const done = useConfirm((target: string) => settle(target, "done"));
  const failed = useConfirm((target: string) => settle(target, "failed"));
  return (
    <span className="mt-2 flex flex-wrap gap-2">
      <Button type="button" variant="outline" size="sm" onClick={() => done.ask(refundId)}>
        {t("refundSettleDone")}
      </Button>
      <Button type="button" variant="outline" size="sm" onClick={() => failed.ask(refundId)}>
        {t("refundSettleFailed")}
      </Button>
      <ConfirmDialog
        {...done.props}
        destructive={false}
        title={t("refundSettleDoneTitle", { amount })}
        description={t("refundSettleDoneBody")}
        confirmLabel={t("refundSettleDone")}
      />
      <ConfirmDialog
        {...failed.props}
        destructive={false}
        title={t("refundSettleFailedTitle", { amount })}
        description={t("refundSettleFailedBody")}
        confirmLabel={t("refundSettleFailed")}
      />
    </span>
  );
}

/** Changes whose ticket it is. */
export function RenameTicket({ id, name }: { id: string; name: string }) {
  const t = useTranslations("orders.detail");
  return (
    <FormDialog
      trigger={
        <Button type="button" variant="ghost" size="sm" aria-label={t("renameOf", { name })}>
          {t("rename")}
        </Button>
      }
      title={t("renameTitle")}
      description={t("renameBody")}
      submitLabel={t("noteSave")}
      onSubmit={(form, run) =>
        run(() => apiRequest("PUT", "/tickets/{id}/name", { params: { id }, body: { name: String(form.get("name") ?? "") } }))
      }
    >
      {() => (
        <Field>
          <FieldLabel htmlFor="ticket-name">{t("ticketName")}</FieldLabel>
          <Input id="ticket-name" name="name" defaultValue={name} required maxLength={MAX_ATTENDEE_NAME_LENGTH} autoComplete="off" />
        </Field>
      )}
    </FormDialog>
  );
}

export function OrderNote({ id, note, canEdit }: { id: string; note: string | null; canEdit: boolean }) {
  const t = useTranslations("orders.detail");
  const { run, pending, error } = useApiAction();
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);
  return (
    <form
      className="space-y-2"
      onInput={() => {
        setSaved(false);
        setDirty(true);
      }}
      onSubmit={(e) => {
        e.preventDefault();
        const text = String(new FormData(e.currentTarget).get("note") ?? "");
        setSaved(false);
        // Before saving: what is typed meanwhile is unsaved again.
        setDirty(false);
        void run(() => apiRequest("PUT", "/orders/{id}/note", { params: { id }, body: { note: text } })).then((ok) => {
          setSaved(ok);
          if (!ok) setDirty(true);
        });
      }}
    >
      <label htmlFor="note" className="text-sm font-medium">
        {t("note")}
      </label>
      <Textarea
        id="note"
        name="note"
        defaultValue={note ?? ""}
        maxLength={2000}
        rows={3}
        readOnly={!canEdit}
        aria-describedby="note-hint"
      />
      <p id="note-hint" className="text-xs text-muted-foreground">
        {t("noteHint")}
      </p>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-3">
          <BusyButton type="submit" variant="outline" pending={pending}>
            {t("noteSave")}
          </BusyButton>
          <p role="status" className="text-sm text-muted-foreground">
            {saved && t("noteSaved")}
          </p>
        </div>
      )}
    </form>
  );
}

/** What a mail about the order looked like: rendered again by the server, shown in a frame that runs nothing. */
export function MailPreview({ id, mailId, label }: { id: string; mailId: string; label: string }) {
  const t = useTranslations("orders.detail");
  const [mail, setMail] = useState<{ subject: string; html: string } | null>(null);
  const { run, pending, error } = useApiAction({ refresh: false });
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open || mail) return;
        void run(async () => {
          const result = await apiRequest("GET", "/orders/{id}/mails/{mailId}/preview", { params: { id, mailId } });
          if (result.ok) setMail(result.data);
          return result;
        });
      }}
    >
      <DialogTrigger
        render={
          <Button type="button" variant="ghost" size="sm" aria-label={t("mailPreviewOf", { mail: label })}>
            <EyeIcon />
            {t("mailPreview")}
          </Button>
        }
      />
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{mail?.subject ?? label}</DialogTitle>
          <DialogDescription>{t("mailPreviewHint")}</DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {pending && <p className="text-sm text-muted-foreground">{t("mailPreviewLoading")}</p>}
        {mail && <iframe title={mail.subject} srcDoc={mail.html} sandbox="" className="h-[60vh] w-full rounded-md border bg-white" />}
      </DialogContent>
    </Dialog>
  );
}
