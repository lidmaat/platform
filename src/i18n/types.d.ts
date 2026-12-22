import type { Locale } from "@/core/locale";
import type messages from "./messages/nl.json";

// Typed keys for t("…") and the locale; nl.json is the source of truth.
declare module "next-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: typeof messages;
  }
}
