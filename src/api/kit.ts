import { createRoute, z } from "@hono/zod-openapi";
import type { Context, MiddlewareHandler } from "hono";
import { ADDRESS_COUNTRIES } from "@/core/address";
import { type ErrorCode, ERRORS } from "@/core/errors";
import { MAX_DISCOUNT_CODE_LENGTH } from "@/core/discounts";
import { FILE_PURPOSES } from "@/core/files";
import { ADDRESS_LIMITS, MAX_TITLE_LENGTH } from "@/core/constants";
import { LOCALES } from "@/core/locale";
import { MAX_PRICE_CENTS } from "@/core/money";
import { MAX_ATTENDEE_NAME_LENGTH } from "@/core/orders";
import { isSafeText } from "@/core/text";
import { isPlausibleDate } from "@/core/time";
import { PASS_SALES, PASS_SCANS, MAX_ZONE_PRICES, TICKET_PRICINGS, TICKET_VISIBILITIES } from "@/core/events";
import { type Permission } from "@/core/security/permissions";
import { userActor } from "@/modules/audit";
import type { TicketType } from "@/modules/events";
import { KEY, LayoutSchema } from "@/seating/layout";
import { requireStaff, requireUser, sessionSecurity, type StaffEnv, type UserEnv } from "./middleware";
import { problemResponse } from "./problem";

// What the routes share: the pieces of a route definition (first), then the schemas several
// routes use (after "Schemas shared by several routes").

/** `{ id }` as a UUID in the path. */
export const IdParams = z.object({ id: z.uuid().openapi({ param: { name: "id", in: "path" } }) });

/** The `content` of a response or request body that is JSON. */
const jsonContent = <T extends z.ZodType>(schema: T) => ({ content: { "application/json": { schema } } });

/** Who is making this request, for the audit trail. */
export const actorOf = (c: Context<StaffEnv>) => userActor(c.get("staff").user, c.req.raw.headers);

type ProblemResponse = ReturnType<typeof problemResponse>;

/**
 * The error responses of a route for OpenAPI: one entry per status, listing the codes that
 * come with it. Status and codes come from ERRORS, so they cannot drift from what is thrown.
 */
export function errorResponses<const C extends readonly ErrorCode[]>(
  ...codes: C
): { [S in (typeof ERRORS)[C[number]][0]]: ProblemResponse } {
  const byStatus = new Map<number, string[]>();
  for (const code of codes) {
    const status = ERRORS[code][0];
    byStatus.set(status, [...(byStatus.get(status) ?? []), `\`${code}\`: ${ERRORS[code][1]}`]);
  }
  return Object.fromEntries([...byStatus].map(([status, list]) => [status, problemResponse(list.join("\n"))])) as never;
}

/** What requireStaff() can answer with. */
const STAFF_ERRORS = ["not_signed_in", "not_staff"] as const;
/** What requireUser() can answer with. */
const USER_ERRORS = ["not_signed_in"] as const;

/** `staff` (default): a staff member. `user`: anyone signed in, staff or not. `public`: no session needed. */
type Auth = "staff" | "user" | "public";

type Method = "get" | "post" | "put" | "patch" | "delete";
/** The success answer: status, description and the schema of the JSON (none: no body). */
type Ok = readonly [status: 200 | 201 | 202 | 204, description: string, schema?: z.ZodType];
type Obj = z.ZodObject | undefined;

type Spec<
  A extends Auth,
  M extends Method,
  O extends Ok,
  C extends readonly ErrorCode[],
  P extends Obj,
  Q extends Obj,
  B extends z.ZodType | undefined,
  F extends Obj,
  BO extends boolean,
> = {
  /** Staff route (default): signed in as staff, with this permission when given. `user`: signed in is enough
   * (the handler reads `c.get("user")`). `public`: no session needed. */
  auth?: A;
  perm?: Permission;
  /** Rate limit: adds its middleware and the `too_many_requests` answer. */
  limit?: MiddlewareHandler;
  /** OpenAPI security of a public route that can still use a session or token. */
  security?: Record<string, string[]>[];
  tag: string;
  method: M;
  path: string;
  summary: string;
  description?: string;
  params?: P;
  query?: Q;
  /** A JSON body; `bodyOptional` when it may be left out. */
  body?: B;
  bodyOptional?: BO;
  /** A multipart/form-data body (uploads). */
  form?: F;
  ok: O;
  errors?: C;
};

type Request<P, Q, B, F, Opt extends boolean> = (P extends z.ZodObject ? { params: P } : Record<never, never>) &
  (Q extends z.ZodObject ? { query: Q } : Record<never, never>) &
  (B extends z.ZodType
    ? { body: { required: Opt extends true ? false : true; content: { "application/json": { schema: B } } } }
    : Record<never, never>) &
  (F extends z.ZodObject ? { body: { required: true; content: { "multipart/form-data": { schema: F } } } } : Record<never, never>);

type OkResponse<O extends Ok> = O[2] extends z.ZodType
  ? { description: string; content: { "application/json": { schema: O[2] } } }
  : { description: string };

/**
 * One route definition for `createRoute`, without the parts every route repeats: the staff
 * middleware and security, the tag, the JSON content wrappers and the error responses (from
 * ERRORS). Each route stays explicit: its own path, schemas and errors.
 */
export function defineRoute<
  const A extends Auth = "staff",
  const M extends Method = Method,
  const O extends Ok = Ok,
  const C extends readonly ErrorCode[] = readonly [],
  P extends Obj = undefined,
  Q extends Obj = undefined,
  B extends z.ZodType | undefined = undefined,
  F extends Obj = undefined,
  const BO extends boolean = false,
>(spec: Spec<A, M, O, C, P, Q, B, F, BO>) {
  const auth = spec.auth ?? "staff";
  const staff = auth === "staff";
  const user = auth === "user";
  const middleware: MiddlewareHandler[] = [];
  if (staff) middleware.push(requireStaff(spec.perm));
  if (user) middleware.push(requireUser());
  if (spec.limit) middleware.push(spec.limit);

  const [status, description, schema] = spec.ok;
  const ok = schema ? { description, ...jsonContent(schema) } : { description };
  const codes: ErrorCode[] = [
    ...(staff ? [...STAFF_ERRORS, ...(spec.perm ? (["missing_permission"] as const) : [])] : []),
    ...(user ? USER_ERRORS : []),
    ...(spec.limit ? (["too_many_requests"] as const) : []),
    ...(spec.errors ?? []),
  ];
  // The permission is part of the document: a client sees which one a route needs before it gets a 403.
  const routeDescription = [spec.description, spec.perm && `Needs the permission \`${spec.perm}\`.`].filter(Boolean).join("\n\n");
  const request = {
    ...(spec.params && { params: spec.params }),
    ...(spec.query && { query: spec.query }),
    ...(spec.body && { body: { required: !spec.bodyOptional, ...jsonContent(spec.body) } }),
    ...(spec.form && { body: { required: true, content: { "multipart/form-data": { schema: spec.form } } } }),
  };

  return createRoute({
    ...(middleware.length > 0 && { middleware }),
    ...(staff || user ? { security: sessionSecurity } : spec.security && { security: spec.security }),
    tags: [spec.tag],
    method: spec.method,
    path: spec.path,
    summary: spec.summary,
    ...(routeDescription && { description: routeDescription }),
    ...(Object.keys(request).length > 0 && { request }),
    responses: { [status]: ok, ...errorResponses(...codes) },
  }) as unknown as (A extends "public" ? unknown : { middleware: [MiddlewareHandler<A extends "user" ? UserEnv : StaffEnv>] }) & {
    method: M;
    path: string;
    request: Request<P, Q, B, F, BO>;
    responses: { [S in O[0]]: OkResponse<O> } & { [S in (typeof ERRORS)[C[number]][0]]: ProblemResponse };
  };
}

// --- Schemas shared by several routes

/** Trimmed text of at most `max` characters, without the characters isSafeText refuses; one line unless `multiline`. */
export const safeText = (max: number, options: { multiline?: boolean } = {}) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((s) => isSafeText(s, options), "Contains characters that are not allowed");

/** The name on a ticket. */
export const AttendeeNameSchema = safeText(MAX_ATTENDEE_NAME_LENGTH).openapi({ example: "An Peeters" });

export const AddressSchema = z
  .object({
    street: safeText(ADDRESS_LIMITS.street).openapi({ example: "Kerkstraat 1" }),
    postalCode: safeText(ADDRESS_LIMITS.postalCode).openapi({ example: "9000" }),
    city: safeText(ADDRESS_LIMITS.city).openapi({ example: "Gent" }),
    country: z
      .string()
      .trim()
      .toUpperCase()
      .refine((c) => (ADDRESS_COUNTRIES as readonly string[]).includes(c), "Not a country from the list")
      .openapi({ example: "BE", description: "ISO 3166-1 alpha-2: BE, NL, LU, FR or DE." }),
  })
  .openapi("Address");

/** A language the organization can offer. */
export const LocaleSchema = z.enum(LOCALES).openapi({ example: "nl" });

/** For a route that works with or without credentials: `security: optionalSecurity("Session")`. */
export const optionalSecurity = (scheme: string): Record<string, string[]>[] => [{ [scheme]: [] }, {}];

/** Text per language, e.g. a season name. Trimmed; may be partial. */
export const LocalizedTextSchema = z
  .object(
    Object.fromEntries(LOCALES.map((l) => [l, safeText(MAX_TITLE_LENGTH).optional()])) as Record<
      (typeof LOCALES)[number],
      z.ZodOptional<z.ZodString>
    >,
  )
  .openapi({ example: { nl: "De Planken", en: "De Planken" } });

/** A calendar day in a year someone means. */
export const DaySchema = z.iso.date().refine(isPlausibleDate, "Not between 2000 and 2100");

/** LocalizedTextSchema with empty languages dropped and at least one language filled in. */
export const RequiredLocalizedTextSchema = LocalizedTextSchema.transform((text) =>
  Object.fromEntries(Object.entries(text).filter(([, v]) => v)),
).refine((text) => Object.keys(text).length > 0, "Fill in at least one language");

/**
 * A registered schema or null. `Schema.nullable()` would make the shared component itself
 * nullable in the OpenAPI document (everywhere it is used), so it is a union instead.
 */
export const orNull = <T extends z.ZodType>(schema: T) => z.union([schema, z.null()]);

/** A discount code as someone types it; whether it counts is decided with the price. */
export const TypedCodeSchema = orNull(safeText(MAX_DISCOUNT_CODE_LENGTH)).openapi({ example: "LEDEN" });

/** Discounts on a basket or an order. */
export const GivenDiscountsSchema = z
  .array(z.object({ name: LocalizedTextSchema, code: orNull(z.string()), amountCents: z.number().int() }))
  .openapi({ description: "What comes off the prices, per discount." });

/** A date as the API shows it (ISO 8601), or null for no date. */
export function iso(date: Date): string;
export function iso(date: Date | null): string | null;
export function iso(date: Date | null): string | null {
  return date ? date.toISOString() : null;
}

export const ZonePricesSchema = z
  .record(z.string().regex(KEY), z.number().int().min(1).max(MAX_PRICE_CENTS).nullable())
  .refine((v) => Object.keys(v).length <= MAX_ZONE_PRICES, { message: `At most ${MAX_ZONE_PRICES} zones.` })
  .openapi({
    description:
      "Per seating zone key (the zones of the performances' seating plans): another price in cents incl. VAT, or null = " +
      "not for sale in that zone. A zone not listed has the ticket type's own price. Free ticket types only take null. " +
      "The same for all performances.",
    example: { "zone-balkon": 1000, "zone-rolstoel": null },
  });

export const LayoutDoc = LayoutSchema.openapi("SeatingLayout", {
  description:
    "Seating plan: `{ version, width, height, zones[], sections[{ key, label, groups[row|table] }], shapes[] }`. " +
    "Rows list seats left to right (`aisleAfter` breaks a row); tables have a `shape` and seats around it. See src/seating/layout.ts.",
});

export const FileSchema = z
  .object({
    id: z.uuid(),
    purpose: z.enum(FILE_PURPOSES),
    filename: z.string(),
    width: z.number().int(),
    height: z.number().int(),
    url: z.string().openapi({ description: "Largest variant (WebP).", example: "/media/3q2-7wFhR0mB5x1yJk9aQw/512.webp" }),
    variants: z.array(z.object({ width: z.number().int(), url: z.string() })).openapi({ description: "Every width, for srcset." }),
  })
  .openapi("File");

const clockTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM")
  .nullable();
export const TicketTypeDatesSchema = z.array(z.object({ performanceId: z.uuid(), entryFrom: clockTime, entryUntil: clockTime })).openapi({
  description:
    "The dates it is sold on; null = all of them, also those added later. With when it gives entry there, on the organization's " +
    "clocks (null = no limit); an `entryUntil` that is not after `entryFrom` is after midnight.",
  example: [{ performanceId: "019e0000-0000-7000-8000-000000000000", entryFrom: "18:00", entryUntil: "02:00" }],
});

/** The dates of a pass, for who holds or buys it. */
export const PassDatesSchema = orNull(
  z.array(z.object({ startsAt: z.iso.datetime(), entryFrom: clockTime, entryUntil: clockTime })),
).openapi({
  description: "A pass: every date it gives entry to. Null for a ticket for one date.",
});

export const EarlyZonePricesSchema = z
  .record(z.string().regex(KEY), z.number().int().min(1).max(MAX_PRICE_CENTS))
  .refine((v) => Object.keys(v).length <= MAX_ZONE_PRICES, { message: `At most ${MAX_ZONE_PRICES} zones.` })
  .openapi({ description: "The early price in zones that have a price of their own; one that is not listed keeps its price." });

export const ticketTypeJson = (t: TicketType) => ({ ...t, earlyUntil: iso(t.earlyUntil) });

export const TicketTypeSchema = z
  .object({
    id: z.uuid(),
    name: LocalizedTextSchema.openapi({ example: { nl: "Volwassene", en: "Adult" } }),
    description: LocalizedTextSchema,
    pricing: z.enum(TICKET_PRICINGS),
    priceCents: z.number().int().nullable().openapi({ description: "Incl. VAT, in cents; null when free.", example: 1250 }),
    zonePrices: ZonePricesSchema,
    visibility: z.enum(TICKET_VISIBILITIES).openapi({ description: "`box_office_only`: only staff can sell it." }),
    minPerOrder: z.number().int().nullable(),
    maxPerOrder: z.number().int().nullable(),
    maxPerPerformance: z.number().int().nullable().openapi({ description: "E.g. at most 20 free tickets per performance." }),
    requiresAttendeeName: z.boolean().openapi({ description: "Online every ticket needs a name; at the box office it is optional." }),
    buyerCanRename: z.boolean().openapi({
      description: "The buyer may change those names on the order page, until the ticket is scanned or its entry begins. Staff always may.",
    }),
    dates: TicketTypeDatesSchema.nullable(),
    passScan: z
      .enum(PASS_SCANS)
      .nullable()
      .openapi({
        description:
          "Set = a pass: one ticket for all its `dates` (at least two, without numbered seats), which takes a place on each. How often it " +
          "goes in: `once` for all dates together, once `per_day`, or once `per_date`. `visits` = a card for `visits` visits, one per " +
          "date: it takes no places. Null = a ticket for one date.",
      }),
    visits: z.number().int().nullable().openapi({ description: "With `passScan: visits`: how many visits the card is for." }),
    flexDates: z.number().int().nullable().openapi({
      description: "Set = a flex pass: for one price the buyer chooses this many of its dates, and gets a ticket for each.",
    }),
    passSaleUntil: z.enum(PASS_SALES).openapi({ description: "A pass is sold online until this date of it starts." }),
    reentry: z.boolean().openapi({ description: "A ticket that is in already may leave and come back in (scan result `reentry`)." }),
    persons: z.number().int().openapi({
      description:
        "More than 1 = a family ticket: its price is for this many people. It takes that many places (or seats) and gives a ticket each.",
    }),
    earlyPriceCents: z.number().int().nullable().openapi({
      description: "The price until `earlyUntil` and for the first `earlyQuantity` tickets, whichever ends first. Null = no early price.",
    }),
    earlyZonePrices: EarlyZonePricesSchema,
    earlyUntil: z.iso.datetime().nullable(),
    earlyQuantity: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "Tickets sold so far, over all dates, decide whether it still counts." }),
  })
  .openapi("TicketType");
