import { OpenAPIHono, z } from "@hono/zod-openapi";
import { MAX_TITLE_LENGTH, MAX_URL_LENGTH } from "@/core/constants";
import { VAT_RATES } from "@/core/money";
import { MAX_SEAT_HOLD_MINUTES, MIN_SEAT_HOLD_MINUTES } from "@/core/orders";
import { HEX_COLOR, LEGAL_FORMS, canonicalTimeZone, isPublicWebsiteUrl, normalizeEnterpriseNumber } from "@/core/organization";
import { getOrganizationSettings, updateOrganizationSettings, getRegional } from "@/modules/organization";
import { userActor } from "@/modules/audit";
import { AddressSchema, FileSchema, LocaleSchema, LocalizedTextSchema, defineRoute, orNull, safeText } from "../kit";
import { limitPerStaff, type StaffEnv } from "../middleware";
import { can } from "@/core/security/permissions";
import { FILE_PURPOSES, MAX_UPLOAD_BYTES, UPLOAD_PERMISSION } from "@/core/files";
import { InvalidCropError, UnsupportedImageError, uploadImage } from "@/modules/files";
import { ApiError } from "../problem";
import { LOCALES } from "@/core/locale";
import { queueEmail } from "@/modules/mail";

// The organization's own details (design doc 03 §organization), page /dashboard/settings.

const VatRateSchema = z.union(VAT_RATES.map((r) => z.literal(r)) as [z.ZodLiteral<0>, z.ZodLiteral<6>, z.ZodLiteral<12>, z.ZodLiteral<21>]);

const SettingsSchema = z
  .object({
    name: z.string().openapi({ description: "Official name.", example: "Toneelschool De Planken vzw" }),
    displayName: LocalizedTextSchema.openapi({ description: "Name shown to visitors per language; empty = the official name." }),
    legalForm: z.enum(LEGAL_FORMS).nullable(),
    enterpriseNumber: z.string().nullable().openapi({ example: "0403.170.701" }),
    vatLiable: z.boolean(),
    defaultVatRate: VatRateSchema.openapi({ description: "VAT (%) of new sales while vatLiable; 6 = cultural events." }),
    seatHoldMinutes: z.number().openapi({ description: "How long a basket is kept, in minutes.", example: 10 }),
    vatNumber: z.string().nullable().openapi({ example: "BE0403170701" }),
    address: orNull(AddressSchema),
    defaultLocale: LocaleSchema,
    enabledLocales: z.array(LocaleSchema).openapi({ description: "Languages for visitors; always includes the default." }),
    timezone: z.string().openapi({ example: "Europe/Brussels" }),
    brandColor: z.string().nullable().openapi({ example: "#0e5a66" }),
    logo: orNull(FileSchema),
    icon: orNull(FileSchema).openapi({ description: "Browser tab icon of the public pages." }),
    iconDark: orNull(FileSchema).openapi({ description: "Tab icon for dark mode; empty = `icon`." }),
    websiteUrl: z.string().nullable().openapi({ example: "https://www.deplanken.be" }),
    contactEmail: z.string().nullable().openapi({ description: "Where replies to the mails go.", example: "info@deplanken.be" }),
    termsUrl: z
      .string()
      .nullable()
      .openapi({ description: "Terms of sale; the checkout links to them.", example: "https://www.deplanken.be/voorwaarden" }),
    privacyUrl: z
      .string()
      .nullable()
      .openapi({ description: "Privacy statement; the checkout links to it.", example: "https://www.deplanken.be/privacy" }),
  })
  .openapi("OrganizationSettings");

const PublicUrlSchema = z
  .string()
  .max(MAX_URL_LENGTH)
  .refine(isPublicWebsiteUrl, "Use the address of a public website (https, a domain name, no login in it)")
  .nullable()
  .openapi({ type: "string", format: "uri", maxLength: MAX_URL_LENGTH });

const PatchSchema = z
  .object({
    name: safeText(MAX_TITLE_LENGTH).min(1),
    displayName: LocalizedTextSchema.transform((t) => Object.fromEntries(Object.entries(t).filter(([, v]) => v))),
    legalForm: z.enum(LEGAL_FORMS).nullable(),
    enterpriseNumber: z
      .string()
      .nullable()
      .transform((v, ctx) => {
        if (v === null || v.trim() === "") return null;
        const normalized = normalizeEnterpriseNumber(v);
        if (!normalized) ctx.addIssue({ code: "custom", message: "Not a valid Belgian enterprise number" });
        return normalized;
      })
      .openapi({ type: "string", description: "Any notation; stored as 0123.456.789. Checked with the check digits." }),
    vatLiable: z.boolean(),
    defaultVatRate: VatRateSchema,
    seatHoldMinutes: z
      .int()
      .min(MIN_SEAT_HOLD_MINUTES)
      .max(MAX_SEAT_HOLD_MINUTES)
      .openapi({ description: "For new baskets; a basket that is open keeps its time." }),
    vatNumber: z
      .string()
      .nullable()
      .transform((v) => (v ? v.replace(/[\s.]/g, "").toUpperCase() : null))
      .pipe(
        z
          .string()
          .regex(/^[A-Z]{2}[0-9A-Z]{2,12}$/, "Not a valid VAT number")
          .nullable(),
      )
      .openapi({ type: "string" }),
    address: orNull(AddressSchema),
    defaultLocale: LocaleSchema,
    enabledLocales: z.array(LocaleSchema).min(1),
    timezone: z
      .string()
      .transform((v, ctx) => {
        const zone = canonicalTimeZone(v);
        if (!zone) ctx.addIssue({ code: "custom", message: "Unknown time zone (use a name such as Europe/Brussels)" });
        return zone ?? v;
      })
      .openapi({
        type: "string",
        description: "IANA name; stored as the runtime spells it (europe/brussels → Europe/Brussels).",
        example: "Europe/Brussels",
      }),
    brandColor: z
      .string()
      .regex(HEX_COLOR, "Use #rrggbb")
      .transform((v) => v.toLowerCase())
      .nullable()
      .openapi({ type: "string" }),
    logoFileId: z.uuid().nullable().openapi({ description: "Id of a file uploaded with purpose `logo` (POST /files)." }),
    iconFileId: z.uuid().nullable().openapi({ description: "Id of a file uploaded with purpose `icon`." }),
    iconDarkFileId: z.uuid().nullable().openapi({ description: "Id of a file uploaded with purpose `icon`." }),
    websiteUrl: PublicUrlSchema,
    contactEmail: orNull(z.string().trim().pipe(z.email().max(254))),
    termsUrl: PublicUrlSchema,
    privacyUrl: PublicUrlSchema,
  })
  .partial()
  .openapi("OrganizationSettingsPatch", { description: "Only the fields to change. `null` clears a field." });

const getRoute = defineRoute({
  perm: "settings.manage",
  tag: "Settings",
  method: "get",
  path: "/settings",
  summary: "Organization settings",
  ok: [200, "Settings", SettingsSchema],
  errors: ["not_set_up"],
});

const patchRoute = defineRoute({
  perm: "settings.manage",
  tag: "Settings",
  method: "patch",
  path: "/settings",
  summary: "Change organization settings",
  body: PatchSchema,
  ok: [200, "Saved; the settings as they are now", SettingsSchema],
  errors: ["invalid_request", "not_set_up"],
});

export const settingsRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(getRoute, async (c) => c.json(await getOrganizationSettings(), 200))
  .openapi(patchRoute, async (c) => {
    const actor = userActor(c.get("staff").user, c.req.raw.headers);
    return c.json(await updateOrganizationSettings(c.req.valid("json"), actor), 200);
  });

// Uploads (design doc 02 §2.21). Uploading only stores the file; attach it by sending its id to
// the feature that uses it (e.g. `logoFileId` in PATCH /settings). Unused uploads are
// removed after a day.

const fraction = z.coerce.number().min(0).max(1).openapi({ type: "number", description: "Crop, as a fraction of the upright image." });

const UploadSchema = z.object({
  file: z
    .instanceof(File)
    .openapi({ type: "string", format: "binary", description: `JPEG, PNG, WebP or SVG, max ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.` }),
  purpose: z.enum(FILE_PURPOSES).openapi({ description: "`logo` needs settings.manage, `image` needs events.manage." }),
  // Optional crop, all four or none: fractions (0–1) of the upright image.
  cropX: fraction.optional(),
  cropY: fraction.optional(),
  cropWidth: fraction.optional(),
  cropHeight: fraction.optional(),
});

const uploadRoute = defineRoute({
  tag: "Files",
  method: "post",
  path: "/files",
  summary: "Upload an image",
  description:
    "Converted to WebP in a few widths, without metadata (EXIF/GPS). SVG is converted to pixels. " +
    "Optionally cropped first (cropX/cropY/cropWidth/cropHeight, fractions of the upright image).",
  form: UploadSchema,
  ok: [201, "Stored", FileSchema],
  errors: ["invalid_request", "unsupported_file_type", "invalid_crop", "payload_too_large"],
});

export const filesRoutes = new OpenAPIHono<StaffEnv>().openapi(uploadRoute, async (c) => {
  const { file, purpose, cropX, cropY, cropWidth, cropHeight } = c.req.valid("form");
  const cropFields = [cropX, cropY, cropWidth, cropHeight];
  if (cropFields.some((v) => v !== undefined) && cropFields.some((v) => v === undefined)) {
    throw new ApiError(400, "invalid_crop", "Send cropX, cropY, cropWidth and cropHeight together.");
  }
  const crop = cropX === undefined ? undefined : { x: cropX, y: cropY!, width: cropWidth!, height: cropHeight! };
  const { user, role } = c.get("staff");
  const permission = UPLOAD_PERMISSION[purpose];
  if (!can(role, permission)) throw new ApiError(403, "missing_permission", `Requires the permission "${permission}".`);
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new ApiError(413, "payload_too_large", `Files can be at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  }

  try {
    const stored = await uploadImage({
      data: Buffer.from(await file.arrayBuffer()),
      filename: file.name,
      purpose,
      userId: user.id,
      crop,
    });
    return c.json(stored, 201);
  } catch (err) {
    if (err instanceof InvalidCropError) throw new ApiError(400, "invalid_crop", "The crop area does not fit the image.");
    if (err instanceof UnsupportedImageError) {
      throw new ApiError(400, "unsupported_file_type", "Upload a JPEG, PNG, WebP or SVG image.");
    }
    throw err;
  }
});

// Mail (design doc 02 §2.11). For now only a test mail, to check the SMTP settings of an instance.

const TestMailRequestSchema = z
  .object({
    locale: z.enum(LOCALES).optional().openapi({ description: "Language of the mail. Default: the organization's." }),
  })
  .openapi("TestMailRequest");

const QueuedMailSchema = z.object({ id: z.uuid().openapi({ description: "The entry in the mail log." }) }).openapi("QueuedMail");

const route = defineRoute({
  perm: "settings.manage",
  // Mail reputation is the instance's: a limit per person.
  limit: limitPerStaff("testMail"),
  tag: "Mail",
  method: "post",
  path: "/mail/test",
  summary: "Send a test mail",
  description:
    "Queues a test mail to the signed-in staff member. The response only means it is queued; " +
    "the worker sends it (and retries when SMTP fails).",
  body: TestMailRequestSchema,
  bodyOptional: true,
  ok: [202, "Queued", QueuedMailSchema],
  errors: ["invalid_request"],
});

export const mailRoutes = new OpenAPIHono<StaffEnv>().openapi(route, async (c) => {
  const { user } = c.get("staff");
  const body = c.req.valid("json") ?? {};
  const locale = body.locale ?? (await getRegional()).defaultLocale;
  const id = await queueEmail({ to: user.email, template: "test", locale, data: { name: user.name } });
  return c.json({ id }, 202);
});
