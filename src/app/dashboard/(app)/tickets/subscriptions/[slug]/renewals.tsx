"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { ConfirmDialog, DataTable, useConfirm } from "@/components/dashboard/crud";
import { FormError, Section, type Status, StatusAlert } from "@/components/dashboard/page-parts";
import { Badge } from "@/components/ui/badge";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ROUTES } from "@/core/constants";
import type { Locale } from "@/core/locale";
import { type LocalizedText, resolveText } from "@/core/text";
import { apiRequest } from "@/lib/api-client";
import { submitHandler, useApiAction } from "@/lib/forms";
import { tableLink } from "@/lib/utils";
import { zonedInput, zonedInputTime } from "@/lib/zoned-input";
import type { RenewalRow, RenewalStart } from "@/modules/subscriptions";
import { BusyButton } from "@/components/common/busy-button";

/** Last season's subscribers keep their seats until a day the organization chooses: starting that, and how far they are. */
export function Renewals({
  subscriptionId,
  slug,
  renewUntil,
  from,
  choices,
  renewals,
  mayManage,
  timeZone,
  fallback,
}: {
  subscriptionId: string;
  slug: string;
  renewUntil: Date | null;
  /** The previous subscription; null as long as renewing has not started. */
  from: { id: string; name: LocalizedText } | null;
  /** The subscriptions it can follow: sold, in the same hall. */
  choices: { id: string; name: string }[];
  renewals: RenewalRow[];
  mayManage: boolean;
  timeZone: string;
  fallback: Locale;
}) {
  const t = useTranslations("subscriptions.renewals");
  const tMap = useTranslations("seatMap");
  const format = useFormatter();
  const locale = useLocale();
  const { run, pending, error, fail } = useApiAction();
  const [status, setStatus] = useState<Status | null>(null);
  const [missed, setMissed] = useState<RenewalStart["missed"]>([]);
  const started = renewUntil !== null;
  const open = renewals.filter((r) => r.status === "open").length;

  async function start(form: FormData) {
    setStatus(null);
    const until = zonedInputTime(String(form.get("until") ?? ""), timeZone);
    if (!until) return fail(t("untilRequired"));
    const fromId = from?.id ?? String(form.get("fromId"));
    // Changing the end mails nobody.
    if (started) await run(() => send({ fromId, until }));
    else starting.ask({ fromId, until });
  }

  const send = async (body: { fromId: string; until: string }) => {
    const result = await apiRequest("PUT", "/subscriptions/{id}/renewals", { params: { id: subscriptionId }, body });
    if (result.ok) {
      const { renewals: count, seats, mailed } = result.data;
      setStatus({ ok: true, text: started && count === 0 ? t("changed") : t("startedResult", { count, seats, mailed }) });
      setMissed(result.data.missed);
    }
    return result;
  };
  const starting = useConfirm(send);
  const reminding = useConfirm(async () => {
    setStatus(null);
    const result = await apiRequest("POST", "/subscriptions/{id}/renewals/remind", { params: { id: subscriptionId } });
    if (result.ok) setStatus({ ok: true, text: t("reminded", { count: result.data.mailed }) });
    return result;
  });

  if (!started && !mayManage) return null;
  return (
    <Section title={t("title")} description={t("description")}>
      {!started && choices.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noChoices")}</p>
      ) : (
        <div className="space-y-4">
          {started && (
            <p className="text-sm">
              {t("running", {
                name: resolveText(from?.name, locale, fallback),
                until: format.dateTime(renewUntil, { dateStyle: "full", timeStyle: "short", timeZone }),
              })}
            </p>
          )}
          {mayManage && (
            <form onSubmit={submitHandler(start)} className="flex flex-wrap items-end gap-3">
              {!started && (
                <Field className="w-auto">
                  <FieldLabel htmlFor="fromId">{t("from")}</FieldLabel>
                  <NativeSelect id="fromId" name="fromId">
                    {choices.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              )}
              <Field className="w-auto">
                <FieldLabel htmlFor="until">{t("until")}</FieldLabel>
                <Input id="until" name="until" type="datetime-local" required defaultValue={zonedInput(renewUntil, timeZone)} />
              </Field>
              <BusyButton type="submit" variant={started ? "outline" : "default"} pending={pending}>
                {t(started ? "change" : "start")}
              </BusyButton>
              {started && open > 0 && (
                <BusyButton type="button" variant="outline" pending={pending} onClick={() => reminding.ask(true)}>
                  {t("remind", { count: open })}
                </BusyButton>
              )}
            </form>
          )}
          <ConfirmDialog
            {...starting.props}
            title={t("startTitle")}
            description={t("startBody")}
            confirmLabel={t("start")}
            destructive={false}
          />
          <ConfirmDialog
            {...reminding.props}
            title={t("remindTitle")}
            description={t("remindBody", { count: open })}
            confirmLabel={t("remind", { count: open })}
            destructive={false}
          />
          <FormError message={error} />
          <div role="status">
            <StatusAlert status={status} />
          </div>
          {missed.length > 0 && (
            <div className="space-y-1 text-sm">
              <p className="font-medium">{t("missed")}</p>
              <ul className="list-disc pl-5">
                {missed.map((m) => (
                  <li key={m.orderId}>
                    <Link href={ROUTES.adminOrder(m.orderId)} className={tableLink}>
                      {m.buyerName || m.number}
                    </Link>
                    {": "}
                    {m.seats
                      .map((s) =>
                        s.groupKind === "table"
                          ? tMap("tableSeat", { seat: s.label })
                          : tMap("rowSeat", { row: s.groupLabel, seat: s.label }),
                      )
                      .join(", ")}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {started && (
            <DataTable
              rows={renewals}
              rowKey={(r) => r.id}
              caption={t("title")}
              empty={<p className="text-sm text-muted-foreground">{t("empty")}</p>}
              columns={[
                {
                  head: t("subscriber"),
                  cell: (r) => (
                    <>
                      {r.buyerName || "–"}
                      {r.buyerEmail && <span className="block text-xs font-normal text-muted-foreground">{r.buyerEmail}</span>}
                    </>
                  ),
                },
                { head: t("seats"), className: "tabular-nums", cell: (r) => r.seatKeys.length },
                {
                  head: t("status"),
                  cell: (r) => <Badge variant={r.status === "renewed" ? "default" : "outline"}>{t(`statuses.${r.status}`)}</Badge>,
                },
                {
                  head: t("order"),
                  cell: (r) => (
                    <Link href={ROUTES.adminOrder((r.order ?? r.previousOrder).id)} className={tableLink}>
                      {r.order ? r.order.number : t("previous", { number: r.previousOrder.number })}
                    </Link>
                  ),
                },
                {
                  head: t("link"),
                  cell: (r) =>
                    r.token &&
                    r.status === "open" && (
                      <a href={ROUTES.publicRenewal(slug, r.token)} target="_blank" rel="noopener noreferrer" className={tableLink}>
                        {t("openLink")}
                        <span className="sr-only">: {r.buyerName}</span>
                      </a>
                    ),
                },
              ]}
            />
          )}
        </div>
      )}
    </Section>
  );
}
