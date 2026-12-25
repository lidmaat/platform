"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { ZonePrices } from "@/core/events";
import type { Locale } from "@/core/locale";
import { centsToInput, parseEuros } from "@/core/money";
import { resolveText } from "@/core/text";
import { errorId, invalidProps, oneOf } from "@/lib/forms";
import type { EventZone } from "@/modules/events";

// The exceptions per zone of a ticket type or a subscription's rate: another price there, or not for sale.

type ZoneMode = "regular" | "other" | "unavailable";
const ZONE_MODES: readonly ZoneMode[] = ["regular", "other", "unavailable"];

const modesOf = (prices: ZonePrices = {}): Record<string, ZoneMode> =>
  Object.fromEntries(Object.entries(prices).map(([key, price]) => [key, price === null ? "unavailable" : "other"]));

/** Reads the fields; `invalid`: the field (`<prefix>zone-<key>`) without a proper amount. `current`: what was saved. */
export function readZonePrices(
  form: FormData,
  zones: EventZone[],
  { prefix = "", current = {}, free = false }: { prefix?: string; current?: ZonePrices; free?: boolean } = {},
): { zonePrices: ZonePrices; invalid?: string } {
  // Exceptions for zones no plan has anymore stay as they were.
  const zonePrices: ZonePrices = Object.fromEntries(Object.entries(current).filter(([key]) => !zones.some((z) => z.key === key)));
  for (const z of zones) {
    const mode = oneOf(ZONE_MODES, form.get(`${prefix}zone-mode-${z.key}`)) ?? "regular";
    if (mode === "unavailable") zonePrices[z.key] = null;
    if (mode === "other" && !free) {
      const price = parseEuros(String(form.get(`${prefix}zone-${z.key}`) ?? "").trim());
      if (price === null || price < 1) return { zonePrices, invalid: `${prefix}zone-${z.key}` };
      zonePrices[z.key] = price;
    }
  }
  return { zonePrices };
}

export function ZonePriceFields({
  id,
  prefix = "",
  zones,
  value,
  free = false,
  defaultLocale,
  errorFor,
}: {
  id: (field: string) => string;
  /** Before the field names, when a form has these fields more than once. */
  prefix?: string;
  zones: EventZone[];
  value?: ZonePrices;
  /** The regular price is free: another price is no choice. */
  free?: boolean;
  defaultLocale: Locale;
  errorFor: (field: string) => string | null;
}) {
  const t = useTranslations("events.ticketTypes");
  const [zoneModes, setZoneModes] = useState(() => modesOf(value));
  const zoneName = (z: EventZone) => resolveText(z.name, defaultLocale, defaultLocale) || z.key;
  const fieldOf = (z: EventZone) => `${prefix}zone-${z.key}`;
  const zoneInError = zones.find((z) => errorFor(fieldOf(z)));
  if (zones.length === 0) return null;

  return (
    <FieldSet>
      <FieldLegend variant="label">{t("zones")}</FieldLegend>
      <FieldDescription>{t("zonesHint")}</FieldDescription>
      {zones.map((z) => {
        const mode = zoneModes[z.key] ?? "regular";
        const current = value?.[z.key];
        return (
          <Field key={z.key} orientation="horizontal" className="flex-wrap" data-invalid={!!errorFor(fieldOf(z)) || undefined}>
            <FieldLabel htmlFor={id(`zone-mode-${z.key}`)} className="w-36 shrink-0 font-normal">
              <span className="size-3 shrink-0 rounded-full" style={{ background: z.color }} aria-hidden />
              <span className="truncate">{zoneName(z)}</span>
              <span className="text-xs text-muted-foreground tabular-nums">{z.seatCount}</span>
            </FieldLabel>
            <NativeSelect
              id={id(`zone-mode-${z.key}`)}
              name={`${prefix}zone-mode-${z.key}`}
              value={free && mode === "other" ? "regular" : mode}
              onChange={(e) => setZoneModes((m) => ({ ...m, [z.key]: oneOf(ZONE_MODES, e.target.value) ?? "regular" }))}
            >
              <option value="regular">{free ? t("zoneFree") : t("zoneRegular")}</option>
              {!free && <option value="other">{t("zoneOther")}</option>}
              <option value="unavailable">{t("zoneUnavailable")}</option>
            </NativeSelect>
            {!free && mode === "other" && (
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">€</span>
                <Input
                  name={fieldOf(z)}
                  inputMode="decimal"
                  aria-label={t("zonePrice", { zone: zoneName(z) })}
                  defaultValue={typeof current === "number" ? centsToInput(current) : ""}
                  placeholder="10,00"
                  required
                  className="w-24"
                  {...invalidProps(id("zones"), errorFor(fieldOf(z)))}
                />
              </div>
            )}
          </Field>
        );
      })}
      {zoneInError && <FieldError id={errorId(id("zones"))}>{errorFor(fieldOf(zoneInError))}</FieldError>}
    </FieldSet>
  );
}
