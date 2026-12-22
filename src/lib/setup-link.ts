import { MAX_NAME_LENGTH, MAX_TITLE_LENGTH } from "@/core/constants";
import { isLocale, type Locale } from "@/core/locale";

// A setup link carries the setup code and some details in the fragment (`/setup#code=…&org=…`): the browser never sends a
// fragment to the server, so it stays out of access logs and the Referer header, and the page removes it from the address bar
// as soon as it has read it. Whoever makes the link (the hosting dashboard) fills in what it already knows; the person who
// opens it still checks everything and chooses the password.

export type SetupPrefill = {
  code?: string;
  organizationName?: string;
  defaultLocale?: Locale;
  adminName?: string;
  adminEmail?: string;
};

const MAX_CODE_LENGTH = 256;
const MAX_EMAIL_LENGTH = 254;

/** What the fragment (`#a=b&c=d`, percent-encoded) fills in. Anything missing, too long or not valid is left out. */
export function parseSetupFragment(hash: string): SetupPrefill {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const text = (key: string, max: number) => {
    const value = params.get(key)?.trim();
    return value && value.length <= max ? value : undefined;
  };
  const locale = params.get("locale");
  return {
    code: text("code", MAX_CODE_LENGTH),
    organizationName: text("org", MAX_TITLE_LENGTH),
    defaultLocale: locale && isLocale(locale) ? locale : undefined,
    adminName: text("name", MAX_NAME_LENGTH),
    adminEmail: text("email", MAX_EMAIL_LENGTH),
  };
}
