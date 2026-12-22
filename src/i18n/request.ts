import { getRequestConfig } from "next-intl/server";
import { cookies, headers } from "next/headers";
import { LOCALE_COOKIE, negotiateLocale } from "@/core/locale";
import { getLocaleSettings } from "@/modules/organization/request";

// next-intl: the language and texts for this request (no language in the URL).
export default getRequestConfig(async () => {
  const [settings, cookieStore, headerList] = await Promise.all([getLocaleSettings(), cookies(), headers()]);
  const locale = negotiateLocale({
    cookie: cookieStore.get(LOCALE_COOKIE)?.value,
    acceptLanguage: headerList.get("accept-language"),
    enabled: settings.enabled,
    fallback: settings.fallback,
  });
  return { locale, timeZone: settings.timeZone, messages: (await import(`./messages/${locale}.json`)).default };
});
