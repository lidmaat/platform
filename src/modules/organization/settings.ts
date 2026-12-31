import { DomainError } from "@/core/errors";
import { inArray } from "drizzle-orm";
import { recordChange } from "@/modules/audit";
import type { Actor } from "@/core/audit";
import type { FilePurpose } from "@/core/files";
import { offeredLocales, type Locale } from "@/core/locale";
import { type LocalizedText } from "@/core/text";
import { DEFAULT_VAT_RATE, type VatRate } from "@/core/money";
import type { LegalForm, OrganizationAddress } from "@/core/organization";
import { db } from "@/db";
import { file, organization } from "@/db/schema";
import { findFileFor } from "@/modules/files";
import { type FileView, toFileView } from "@/modules/files/view";

// The organization's settings page (/dashboard/settings, design doc 03 §organization). Input is
// validated by the API; this module only reads and writes the single organization row.

export type OrganizationSettingsView = {
  name: string;
  displayName: LocalizedText;
  legalForm: LegalForm | null;
  enterpriseNumber: string | null;
  vatLiable: boolean;
  /** Applies to sales only while `vatLiable`; otherwise everything is sold without VAT. */
  defaultVatRate: VatRate;
  vatNumber: string | null;
  address: OrganizationAddress | null;
  defaultLocale: Locale;
  enabledLocales: Locale[];
  timezone: string;
  brandColor: string | null;
  logo: FileView | null;
  /** Browser tab icon of the public pages, and the one for dark mode. */
  icon: FileView | null;
  iconDark: FileView | null;
  websiteUrl: string | null;
  /** Where replies to the mails go, shown on the public pages. */
  contactEmail: string | null;
  /** Terms of sale and privacy statement: the checkout links to them. */
  termsUrl: string | null;
  privacyUrl: string | null;
};

/** The image fields: an uploaded file of this purpose, or null to remove it. */
const FILE_FIELDS = { logoFileId: "logo", iconFileId: "icon", iconDarkFileId: "icon" } as const satisfies Record<string, FilePurpose>;
type FileField = keyof typeof FILE_FIELDS;

/** A file field points to something that is not an upload with the right purpose. */
const invalidFile = (field: FileField) =>
  new DomainError("invalid_request", [{ path: field, message: `Not an uploaded ${FILE_FIELDS[field]}` }]);

export type OrganizationSettingsPatch = Partial<Omit<OrganizationSettingsView, "logo" | "icon" | "iconDark">> &
  Partial<Record<FileField, string | null>>;

/** The columns a patch may set, one by one: a field that is not listed here never reaches the update. */
const COLUMNS = [
  "name",
  "displayName",
  "legalForm",
  "enterpriseNumber",
  "vatLiable",
  "vatNumber",
  "address",
  "timezone",
  "brandColor",
  "websiteUrl",
  "contactEmail",
  "termsUrl",
  "privacyUrl",
  ...(Object.keys(FILE_FIELDS) as FileField[]),
] as const satisfies readonly (keyof OrganizationSettingsPatch)[];

function pick<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.filter((k) => source[k] !== undefined).map((k) => [k, source[k]])) as Pick<T, K>;
}

export async function getOrganizationSettings(): Promise<OrganizationSettingsView> {
  const [row] = await db().select().from(organization).limit(1);
  if (!row) throw new DomainError("not_set_up");
  const ids = [row.logoFileId, row.iconFileId, row.iconDarkFileId].filter((id) => id !== null);
  const files = ids.length ? await db().select().from(file).where(inArray(file.id, ids)) : [];
  const view = (id: string | null) => {
    const found = files.find((f) => f.id === id);
    return found ? toFileView(found) : null;
  };
  return {
    name: row.name,
    displayName: row.displayName,
    legalForm: row.legalForm,
    enterpriseNumber: row.enterpriseNumber,
    vatLiable: row.vatLiable,
    defaultVatRate: row.settings.defaultVatRate ?? DEFAULT_VAT_RATE,
    vatNumber: row.vatNumber,
    address: row.address,
    defaultLocale: row.defaultLocale,
    enabledLocales: offeredLocales(row.defaultLocale, row.enabledLocales),
    timezone: row.timezone,
    brandColor: row.brandColor,
    logo: view(row.logoFileId),
    icon: view(row.iconFileId),
    iconDark: view(row.iconDarkFileId),
    websiteUrl: row.websiteUrl,
    contactEmail: row.contactEmail,
    termsUrl: row.termsUrl,
    privacyUrl: row.privacyUrl,
  };
}

/** Saves the given fields. The default language is always one of the enabled languages. */
export async function updateOrganizationSettings(patch: OrganizationSettingsPatch, actor: Actor): Promise<OrganizationSettingsView> {
  for (const [field, purpose] of Object.entries(FILE_FIELDS) as [FileField, FilePurpose][]) {
    const id = patch[field];
    if (id && !(await findFileFor(id, purpose))) throw invalidFile(field);
  }
  await db().transaction(async (tx) => {
    const [current] = await tx.select().from(organization).for("update");
    if (!current) throw new DomainError("not_set_up");
    const defaultLocale = patch.defaultLocale ?? current.defaultLocale;
    const enabledLocales = offeredLocales(defaultLocale, patch.enabledLocales ?? current.enabledLocales);
    const next = {
      ...pick(patch, COLUMNS),
      defaultLocale,
      enabledLocales,
      settings: patch.defaultVatRate === undefined ? current.settings : { ...current.settings, defaultVatRate: patch.defaultVatRate },
    };
    await tx.update(organization).set(next);
    // The settings column is jsonb: compare its fields, not the whole object.
    await recordChange(tx, actor, {
      action: "settings.update",
      entity: { type: "organization" },
      before: { ...current, settings: undefined, defaultVatRate: current.settings.defaultVatRate ?? DEFAULT_VAT_RATE },
      after: { ...next, settings: undefined, defaultVatRate: patch.defaultVatRate },
    });
  });
  return getOrganizationSettings();
}
