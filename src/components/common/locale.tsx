"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { LOCALES, LOCALE_NAMES, isLocale, localeCookie, type Locale } from "@/core/locale";
import { LanguagesIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * The default language and the languages offered, for the setup and the settings page. The
 * default is always one of the offered ones: its checkbox is on and disabled, and a hidden
 * field carries it, so `form.getAll("enabledLocales")` is the whole list.
 */
export function LocaleFields({
  defaultLocale: initialDefault,
  enabledLocales: initialEnabled,
  labels,
}: {
  defaultLocale: Locale;
  enabledLocales: readonly Locale[];
  labels: { defaultLocale: string; defaultLocaleHint?: string; enabledLocales: string; enabledLocalesHint: string };
}) {
  const [defaultLocale, setDefaultLocale] = useState(initialDefault);
  const [enabled, setEnabled] = useState<ReadonlySet<Locale>>(new Set(initialEnabled));

  function toggle(locale: Locale, on: boolean) {
    setEnabled((current) => {
      const next = new Set(current);
      if (on) next.add(locale);
      else next.delete(locale);
      return next;
    });
  }

  return (
    <>
      <Field>
        <FieldLabel htmlFor="defaultLocale">{labels.defaultLocale}</FieldLabel>
        <NativeSelect
          id="defaultLocale"
          name="defaultLocale"
          value={defaultLocale}
          onChange={(e) => isLocale(e.target.value) && setDefaultLocale(e.target.value)}
        >
          {LOCALES.map((l) => (
            <option key={l} value={l} lang={l}>
              {LOCALE_NAMES[l]}
            </option>
          ))}
        </NativeSelect>
        {labels.defaultLocaleHint && <FieldDescription>{labels.defaultLocaleHint}</FieldDescription>}
      </Field>
      <Field>
        <fieldset className="contents">
          <legend className="mb-2 text-sm font-medium">{labels.enabledLocales}</legend>
          <div className="flex gap-4">
            {LOCALES.map((l) => (
              <label key={l} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  value={l}
                  {...(l === defaultLocale ? {} : { name: "enabledLocales" })}
                  checked={l === defaultLocale || enabled.has(l)}
                  disabled={l === defaultLocale}
                  onChange={(e) => toggle(l, e.target.checked)}
                  className="size-4"
                />
                <span lang={l}>{LOCALE_NAMES[l]}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {/* A disabled checkbox is not submitted. */}
        <input type="hidden" name="enabledLocales" value={defaultLocale} />
        <FieldDescription>{labels.enabledLocalesHint}</FieldDescription>
      </Field>
    </>
  );
}

/** Stores the chosen language in a cookie and re-renders the page in it. */
function useChangeLocale(current: Locale) {
  const router = useRouter();
  return (value: Locale) => {
    if (value === current) return;
    document.cookie = localeCookie(value, location.protocol === "https:");
    router.refresh();
  };
}

/** Radio items for a dropdown menu, one per language. */
export function LocaleRadioGroup({
  locales,
  current,
  onChange,
}: {
  locales: readonly Locale[];
  current: Locale;
  /** Called after the cookie is set, e.g. to also store the choice on the account. */
  onChange?: (locale: Locale) => void;
}) {
  const changeLocale = useChangeLocale(current);
  return (
    <DropdownMenuRadioGroup
      value={current}
      onValueChange={(value: Locale) => {
        changeLocale(value);
        if (value !== current) onChange?.(value);
      }}
    >
      {locales.map((l) => (
        <DropdownMenuRadioItem key={l} value={l} lang={l} closeOnClick>
          {LOCALE_NAMES[l]}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

export function LocaleSelect({ locales, current, label }: { locales: readonly Locale[]; current: Locale; label: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} title={label} />}>
        <LanguagesIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        <LocaleRadioGroup locales={locales} current={current} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
