"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import type { components } from "@/api/openapi-types";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { MAX_DISCOUNT_CODE_LENGTH } from "@/core/discounts";
import { type Problem } from "@/core/errors";
import { type Locale } from "@/core/locale";
import { CURRENCY } from "@/core/money";
import { resolveText } from "@/core/text";
import type { ApiResult } from "@/lib/api-client";
import { errorId, invalidProps, useProblemText } from "@/lib/forms";

// The price with its discounts, for the checkout and the box office: the server works it out (src/modules/orders/discounts.ts),
// the pages only show it.

type OrderPrice = components["schemas"]["OrderPrice"];
type Discounts = OrderPrice["discounts"];

/** Not for every key: someone going through a list of ticket types asks once. */
const WAIT_MS = 250;

/**
 * Asks the server what `choice` costs, again whenever it or the applied code changes. `known`: the price is already there
 * (the basket's own), so it only asks for a code. Null for `choice`: nothing is chosen.
 */
export function useOrderPrice<C extends object>(
  choice: C | null,
  known: Omit<OrderPrice, "code"> | null,
  ask: (body: C & { discountCode: string | null }) => Promise<ApiResult<OrderPrice>>,
) {
  const [typed, setTyped] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [answer, setAnswer] = useState<{ key: string; price: OrderPrice | null; problem: Problem | null } | null>(null);

  const key = choice && (code || !known) ? JSON.stringify([round, code, choice]) : null;
  useEffect(() => {
    if (!key || !choice) return;
    let stale = false;
    const timer = setTimeout(() => {
      void ask({ ...choice, discountCode: code }).then((r) => {
        if (!stale) setAnswer(r.ok ? { key, price: r.data, problem: null } : { key, price: null, problem: r.problem });
      });
    }, WAIT_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` holds everything that is asked
  }, [key]);

  const pending = key !== null && answer?.key !== key;
  const price = key === null ? known : (answer?.price ?? null);
  const result = key !== null && !pending && code ? (answer?.price?.code ?? null) : null;
  const counts = result === "applied" || result === "not_better";
  const wanted = typed.trim() || null;
  return {
    price,
    pending,
    typed,
    setTyped: (value: string) => {
      setTyped(value);
      if (!value.trim()) setCode(null);
    },
    /** The code to order with: only one that counts. */
    code: counts ? code : null,
    /** What the server said about the code, and why it could not answer. */
    result,
    problem: code && !pending ? (answer?.problem ?? null) : null,
    /** Something is typed that was not applied yet. */
    unapplied: wanted !== code,
    apply: () => setCode(wanted),
    clear: () => {
      setTyped("");
      setCode(null);
    },
    /** Asks again: the server refused the price that was shown. */
    refresh: () => setRound((n) => n + 1),
  };
}

type CodeState = ReturnType<typeof useOrderPrice>;

/** The field for a discount code, with what became of it. */
export function DiscountCodeField({ state, disabled }: { state: CodeState; disabled?: boolean }) {
  const t = useTranslations("public.discount");
  const problemText = useProblemText();
  const { typed, result, problem, unapplied } = state;
  const text = (): string | null => {
    if (unapplied || !result) return null;
    const [reason, count] = result.split(":");
    return t(`results.${reason}` as "results.applied", { count: Number(count ?? 0) });
  };
  const good = result === "applied" || result === "not_better";
  const error = unapplied ? null : problem ? problemText(problem) : good ? null : text();
  return (
    <Field data-invalid={!!error || undefined}>
      <FieldLabel htmlFor="discountCode">{t("code")}</FieldLabel>
      <div className="flex gap-2">
        <Input
          id="discountCode"
          value={typed}
          onChange={(e) => state.setTyped(e.target.value)}
          onKeyDown={(e) => {
            // Enter applies the code; it does not place the order.
            if (e.key !== "Enter") return;
            e.preventDefault();
            state.apply();
          }}
          maxLength={MAX_DISCOUNT_CODE_LENGTH}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          disabled={disabled}
          className="min-w-0 uppercase"
          {...invalidProps("discountCode", error)}
        />
        {!unapplied && typed ? (
          <Button type="button" variant="outline" disabled={disabled} onClick={state.clear}>
            {t("remove")}
          </Button>
        ) : (
          <Button type="button" variant="outline" disabled={disabled || !typed.trim()} onClick={state.apply}>
            {t("apply")}
          </Button>
        )}
      </div>
      <FieldError id={errorId("discountCode")}>{error}</FieldError>
      <FieldDescription role="status">{good ? text() : null}</FieldDescription>
    </Field>
  );
}

/** What comes off, per discount: above a total. */
export function DiscountLines({ discounts, fallback }: { discounts: Discounts; fallback: Locale }) {
  const locale = useLocale();
  const format = useFormatter();
  if (discounts.length === 0) return null;
  return (
    <ul className="space-y-1 text-sm">
      {discounts.map((d, i) => (
        <li key={i} className="flex justify-between gap-2">
          <span>
            {resolveText(d.name, locale, fallback)}
            {d.code && <span className="text-muted-foreground"> ({d.code})</span>}
          </span>
          <span className="tabular-nums">{format.number(-d.amountCents / 100, { style: "currency", currency: CURRENCY })}</span>
        </li>
      ))}
    </ul>
  );
}
