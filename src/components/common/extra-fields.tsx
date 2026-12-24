"use client";

import { useFormatter, useLocale } from "next-intl";
import { Input } from "@/components/ui/input";
import { type Locale } from "@/core/locale";
import { CURRENCY } from "@/core/money";
import { resolveText } from "@/core/text";
import type { ExtraForSale } from "@/modules/events";

export type ChosenExtras = Record<string, number>;

/** What is chosen, for the API. */
export const extraChoices = (chosen: ChosenExtras) =>
  Object.entries(chosen).flatMap(([extraId, quantity]) => (quantity > 0 ? [{ extraId, quantity }] : []));

/** What it costs, by the prices on the page. */
export const extrasCents = (extras: readonly ExtraForSale[], chosen: ChosenExtras) =>
  extras.reduce((sum, e) => sum + e.priceCents * (chosen[e.id] ?? 0), 0);

/** How many of each extra, at the checkout and the box office. */
export function ExtraFields({
  extras,
  chosen,
  onChange,
  fallback,
  texts,
}: {
  extras: ExtraForSale[];
  chosen: ChosenExtras;
  onChange: (chosen: ChosenExtras) => void;
  fallback: Locale;
  texts: { left: (count: number) => string; soldOut: string; free: string };
}) {
  const locale = useLocale();
  const format = useFormatter();
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {extras.map((e) => {
        const max = Math.min(e.left ?? 100, 100);
        const description = resolveText(e.description, locale, fallback);
        return (
          <li key={e.id} className="flex items-center justify-between gap-3 p-3 text-sm">
            <label htmlFor={`extra-${e.id}`}>
              <span className="block font-medium">{resolveText(e.name, locale, fallback)}</span>
              {description && <span className="block">{description}</span>}
              <span className="text-muted-foreground">
                {e.priceCents === 0 ? texts.free : format.number(e.priceCents / 100, { style: "currency", currency: CURRENCY })}
                {e.left !== null && e.left > 0 && ` · ${texts.left(e.left)}`}
              </span>
            </label>
            {max === 0 ? (
              <span className="shrink-0 text-muted-foreground">{texts.soldOut}</span>
            ) : (
              <Input
                id={`extra-${e.id}`}
                type="number"
                inputMode="numeric"
                min={0}
                max={max}
                value={chosen[e.id] ?? 0}
                onChange={(event) =>
                  onChange({ ...chosen, [e.id]: Math.min(100, Math.max(0, Math.floor(Number(event.target.value) || 0))) })
                }
                className="w-20 text-right"
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}
