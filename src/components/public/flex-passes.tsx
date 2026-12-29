"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useRef, useState } from "react";
import { type Cart, CartSummary, endOf, ticketCount, useBasketEnd, useBasketText } from "@/components/public/cart-summary";
import { releaseSeat, useAnnouncer, useBasketRead } from "@/components/public/use-basket";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { earlyText } from "@/core/events";
import type { Locale } from "@/core/locale";
import { resolveText } from "@/core/text";
import { type ApiResult, apiRequest } from "@/lib/api-client";
import { useApiAction } from "@/lib/forms";
import type { PublicFlexPass } from "@/modules/events";
import { BusyButton } from "@/components/common/busy-button";

// Flex passes on the event's page: the buyer ticks as many dates as the pass is for, and it goes in the basket below. Again
// for somebody else.

export function FlexPasses({
  eventSlug,
  passes,
  fallback,
  timeZone,
}: {
  eventSlug: string;
  passes: PublicFlexPass[];
  fallback: Locale;
  timeZone: string;
}) {
  const t = useTranslations("public.flex");
  const tCart = useTranslations("public.cart");
  const tPublic = useTranslations("public");
  const tEarly = useTranslations("public.early");
  const format = useFormatter();
  const locale = useLocale();
  const basketText = useBasketText();
  const { announce, region } = useAnnouncer();
  const { run, pending, error, clearError } = useApiAction({ refresh: false });
  const [cart, setCart] = useState<Cart | null>(null);
  const [expired, setExpired] = useState(false);
  const [chosen, setChosen] = useState<Record<string, string[]>>({});

  const basket = useBasketRead(setCart);
  const heading = useRef<HTMLHeadingElement>(null);
  const over = useCallback(() => {
    setCart(null);
    setExpired(true);
  }, []);
  const empty = ticketCount(cart) === 0;
  useBasketEnd(endOf(cart), over);

  async function change(call: () => Promise<ApiResult<Cart>>, done?: () => void) {
    if (pending) return;
    clearError();
    setExpired(false);
    await run(async () => {
      const result = await call();
      if (result.ok) {
        setCart(result.data);
        // The basket goes with its last line, and the focus on it.
        if (!empty && ticketCount(result.data) === 0) heading.current?.focus();
        announce(basketText(result.data));
        done?.();
      }
      return result;
    });
  }
  const euros = (cents: number) => format.number(cents / 100, { style: "currency", currency: "EUR" });

  return (
    <section aria-labelledby="flex" className="space-y-5 rounded-xl border bg-card p-5 text-sm shadow-sm">
      {region}
      <h2 id="flex" ref={heading} tabIndex={-1} className="font-semibold text-muted-foreground focus:outline-none">
        {t("title")}
      </h2>
      {passes.map((pass) => {
        const dates = chosen[pass.id] ?? [];
        const enough = dates.length === pass.flexDates;
        const description = resolveText(pass.description, locale, fallback);
        return (
          <fieldset key={pass.id} className="space-y-2">
            <legend className="flex w-full flex-wrap justify-between gap-x-3 font-medium">
              <span>{resolveText(pass.name, locale, fallback)}</span>
              <span className="tabular-nums">{pass.priceCents === null ? tPublic("free") : euros(pass.priceCents)}</span>
            </legend>
            {description && <p className="text-muted-foreground">{description}</p>}
            {pass.early && (
              <p className="text-muted-foreground">{earlyText(pass.early, euros(pass.early.regularCents), format, tEarly, timeZone)}</p>
            )}
            <p id={`${pass.id}-hint`}>{t("choose", { count: pass.flexDates, total: pass.dates.length })}</p>
            <ul className="space-y-1.5">
              {pass.dates.map((d) => {
                const checked = dates.includes(d.performanceSlug);
                return (
                  <li key={d.performanceSlug}>
                    <label className="flex items-center gap-2 has-disabled:text-muted-foreground">
                      <input
                        type="checkbox"
                        className="size-4"
                        checked={checked}
                        disabled={pending || !d.free || (enough && !checked)}
                        aria-describedby={`${pass.id}-hint`}
                        onChange={() =>
                          setChosen({
                            ...chosen,
                            [pass.id]: checked ? dates.filter((s) => s !== d.performanceSlug) : [...dates, d.performanceSlug],
                          })
                        }
                      />
                      <span>
                        {format.dateTime(d.startsAt, { weekday: "short", day: "numeric", month: "long", timeZone })}
                        {" · "}
                        {format.dateTime(d.startsAt, { timeStyle: "short", timeZone })}
                        {!d.free && ` (${t("full")})`}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <BusyButton
              type="button"
              size="sm"
              pending={pending}
              disabled={!enough}
              onClick={() =>
                void change(
                  () => apiRequest("POST", "/cart/flex-passes", { body: { eventSlug, ticketTypeId: pass.id, performanceSlugs: dates } }),
                  () => setChosen({ ...chosen, [pass.id]: [] }),
                )
              }
            >
              {enough ? t("add") : t("chosen", { count: dates.length, total: pass.flexDates })}
            </BusyButton>
          </fieldset>
        );
      })}
      {basket.alert}
      {(error || expired) && (
        <Alert variant={error ? "destructive" : undefined}>
          <AlertDescription>{error ?? tCart("expired")}</AlertDescription>
        </Alert>
      )}
      {!empty && (
        <aside aria-label={tCart("title")} className="space-y-3 border-t pt-4">
          <h3 tabIndex={-1} className="font-semibold focus:outline-none">
            {tCart("title")}
          </h3>
          <CartSummary
            cart={cart}
            performanceSlug=""
            timeZone={timeZone}
            fallback={fallback}
            pending={pending}
            onRemoveSeat={(seat) => void change(() => releaseSeat(cart, seat))}
            onRemovePlace={(p) =>
              void change(() =>
                apiRequest("POST", "/cart/places", {
                  body: { eventSlug: p.eventSlug, performanceSlug: p.performanceSlug, ticketTypeId: p.ticketTypeId, quantity: 0 },
                }),
              )
            }
            onRemoveFlex={(id) => void change(() => apiRequest("DELETE", "/cart/flex-passes/{id}", { params: { id } }))}
          />
        </aside>
      )}
    </section>
  );
}
