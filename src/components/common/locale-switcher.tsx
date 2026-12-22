import { getLocale, getTranslations } from "next-intl/server";
import { getLocaleSettings } from "@/modules/organization/request";
import { LocaleSelect } from "./locale";

/** Language picker; hidden when the organization offers only one language. */
export async function LocaleSwitcher() {
  const [{ enabled }, locale, t] = await Promise.all([getLocaleSettings(), getLocale(), getTranslations("common")]);
  if (enabled.length < 2) return null;
  return <LocaleSelect locales={enabled} current={locale} label={t("language")} />;
}
