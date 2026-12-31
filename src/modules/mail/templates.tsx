import type { ReactNode } from "react";
import { createTranslator } from "use-intl/core";
import { z } from "zod";
import { LOCALES, type Locale } from "@/core/locale";
import type { LocalizedText } from "@/core/text";
import en from "@/i18n/messages/en.json";
import nl from "@/i18n/messages/nl.json";
import { ROUTES } from "@/core/constants";
import { CURRENCY } from "@/core/money";
import { Button, Heading, type MailBrand, Paragraph } from "./components";

// Every mail Lidmaat sends. Texts come from the "emails" namespace of src/i18n/messages, so
// mails are translated like the rest of the UI (use-intl directly: the worker has no Next.js).

const MESSAGES: Record<Locale, typeof nl> = { nl, en };

export function emailTranslator(locale: Locale) {
  return createTranslator({ locale, messages: MESSAGES[locale], namespace: "emails" });
}

type EmailTranslator = ReturnType<typeof emailTranslator>;

/** A role's name (the organization's own, design doc 05 §6) in the mail's language, else in any it has. */
const roleName = (locale: Locale, role: LocalizedText) => role[locale] || Object.values(role).find(Boolean) || "";

type Context<D> = {
  t: EmailTranslator;
  locale: Locale;
  data: D;
  organizationName: string;
  appUrl: string;
  brand: MailBrand;
  canReply: boolean;
};

export type Template<D> = {
  /**
   * What the mail needs, checked when it is queued and again in the worker:
   * a job queued by an older version of the app may not fit the template any more.
   */
  data: z.ZodType<D>;
  subject: (ctx: Context<D>) => string;
  /** Short line shown next to the subject in the inbox. */
  preview: (ctx: Context<D>) => string;
  body: (ctx: Context<D>) => ReactNode;
};

const define = <D,>(template: Template<D>) => template;

const name = z.string().min(1).max(200);
export const SECURITY_CHANGES = ["twoFactorEnabled", "twoFactorDisabled", "backupCodes"] as const;
/** Changes every admin hears about (src/modules/staff/alerts.ts). */
export const ADMIN_ALERTS = ["paymentProvider", "roleChange", "adminInvited", "twoFactorDisabled"] as const;
const token = z.string().min(1).max(200);
const movedDetails = z.object({ when: z.string().min(1).max(100), venue: z.string().max(300).optional() });
const detailsText = (d: z.infer<typeof movedDetails>) => [d.when, d.venue].filter(Boolean).join(", ");

const waitingData = z.object({
  firstName: name,
  eventTitle: z.string().max(300),
  date: z.string().min(1).max(100),
  count: z.number().int().positive(),
  token,
});
const seatLabel = z.object({ groupKind: z.string(), groupLabel: z.string(), label: z.string() });
const euros = (locale: Locale, cents: number) =>
  new Intl.NumberFormat(locale, { style: "currency", currency: CURRENCY }).format(cents / 100);

export const templates = {
  /** Checks the mail setup end to end (POST /api/v1/mail/test). */
  test: define({
    data: z.object({ name }),
    subject: ({ t, organizationName }) => t("test.subject", { organization: organizationName }),
    preview: ({ t }) => t("test.preview"),
    body: ({ brand, t, data, organizationName, appUrl }) => (
      <>
        <Heading>{t("test.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.name })}</Paragraph>
        <Paragraph>{t("test.body", { organization: organizationName })}</Paragraph>
        <Button brand={brand} href={`${appUrl}${ROUTES.dashboard}`}>
          {t("test.button")}
        </Button>
      </>
    ),
  }),

  /** Link to choose a new password (src/modules/auth/hooks.ts). */
  passwordReset: define({
    data: z.object({ name, token, minutes: z.number().int().positive() }),
    subject: ({ t, organizationName }) => t("passwordReset.subject", { organization: organizationName }),
    preview: ({ t, data }) => t("passwordReset.preview", { minutes: data.minutes }),
    body: ({ brand, t, data, appUrl }) => (
      <>
        <Heading>{t("passwordReset.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.name })}</Paragraph>
        <Paragraph>{t("passwordReset.body", { minutes: data.minutes })}</Paragraph>
        <Button brand={brand} href={`${appUrl}${ROUTES.resetPassword(data.token)}`}>
          {t("passwordReset.button")}
        </Button>
        <Paragraph>{t("passwordReset.ignore")}</Paragraph>
      </>
    ),
  }),

  /** Sent after a reset, so the owner notices one they did not ask for. */
  passwordChanged: define({
    data: z.object({ name }),
    subject: ({ t, organizationName }) => t("passwordChanged.subject", { organization: organizationName }),
    preview: ({ t }) => t("passwordChanged.preview"),
    body: ({ brand, t, data, appUrl }) => (
      <>
        <Heading>{t("passwordChanged.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.name })}</Paragraph>
        <Paragraph>{t("passwordChanged.body")}</Paragraph>
        <Paragraph>{t("passwordChanged.notYou")}</Paragraph>
        <Button brand={brand} href={`${appUrl}${ROUTES.forgotPassword}`}>
          {t("passwordChanged.button")}
        </Button>
      </>
    ),
  }),

  /** 2FA turned on or off, or new backup codes (src/modules/auth/hooks.ts). */
  securityNotice: define({
    data: z.object({ name, change: z.enum(SECURITY_CHANGES) }),
    subject: ({ t, organizationName }) => t("securityNotice.subject", { organization: organizationName }),
    preview: ({ t }) => t("securityNotice.preview"),
    body: ({ brand, t, data, appUrl }) => (
      <>
        <Heading>{t("securityNotice.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.name })}</Paragraph>
        <Paragraph>{t(`securityNotice.change.${data.change}`)}</Paragraph>
        <Paragraph>{t("securityNotice.notYou")}</Paragraph>
        <Button brand={brand} href={`${appUrl}${ROUTES.forgotPassword}`}>
          {t("securityNotice.button")}
        </Button>
      </>
    ),
  }),

  /** Someone changed something an intruder would change first; told to the other admins (src/modules/staff/alerts.ts). */
  adminAlert: define({
    data: z.object({ name, actor: name, change: z.enum(ADMIN_ALERTS), subject: z.string().min(1).max(300) }),
    subject: ({ t, organizationName }) => t("adminAlert.subject", { organization: organizationName }),
    preview: ({ t, data }) => t("adminAlert.preview", { actor: data.actor }),
    body: ({ brand, t, data, appUrl }) => (
      <>
        <Heading>{t("adminAlert.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.name })}</Paragraph>
        <Paragraph>{t(`adminAlert.change.${data.change}`, { actor: data.actor, subject: data.subject })}</Paragraph>
        <Paragraph>{t("adminAlert.why")}</Paragraph>
        <Paragraph>{t("adminAlert.notRight")}</Paragraph>
        <Button brand={brand} href={`${appUrl}${ROUTES.audit}`}>
          {t("adminAlert.button")}
        </Button>
      </>
    ),
  }),

  /**
   * The order is paid: its tickets as a PDF in the attachment (drawn by the worker, src/modules/mail/worker.ts)
   * and the link to the order page (src/modules/orders/confirm.ts).
   */
  orderConfirmed: define({
    data: z.object({ firstName: name, number: z.string().min(1).max(40), eventTitle: z.string().max(300), token }),
    subject: ({ t, data }) => t("orderConfirmed.subject", { event: data.eventTitle }),
    preview: ({ t, data }) => t("orderConfirmed.preview", { number: data.number }),
    body: ({ brand, t, data, appUrl }) => (
      <>
        <Heading>{t("orderConfirmed.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.firstName })}</Paragraph>
        <Paragraph>{t("orderConfirmed.body", { event: data.eventTitle, number: data.number })}</Paragraph>
        <Button brand={brand} href={`${appUrl}${ROUTES.order(data.token)}`}>
          {t("orderConfirmed.button")}
        </Button>
        <Paragraph>{t("orderConfirmed.link")}</Paragraph>
      </>
    ),
  }),

  /** Staff cancelled the order (src/modules/orders/admin.ts). */
  orderCancelled: define({
    data: z.object({
      firstName: name,
      number: z.string().min(1).max(40),
      refundCents: z.number().int().positive().optional(),
      /** The refund is on its way (through the provider), not done yet. */
      refundSoon: z.boolean().optional(),
      /** The whole performance was cancelled. */
      performanceCancelled: z.boolean().optional(),
    }),
    subject: ({ t, data }) =>
      t(data.performanceCancelled ? "performanceCancelled.subject" : "orderCancelled.subject", { number: data.number }),
    preview: ({ t, data }) => t(data.performanceCancelled ? "performanceCancelled.preview" : "orderCancelled.preview"),
    body: ({ t, data, locale, canReply }) => (
      <>
        <Heading>{t("orderCancelled.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.firstName })}</Paragraph>
        <Paragraph>{t(data.performanceCancelled ? "performanceCancelled.body" : "orderCancelled.body", { number: data.number })}</Paragraph>
        <Paragraph>
          {data.refundCents
            ? t(data.refundSoon ? "refundSoon" : "refunded", { amount: euros(locale, data.refundCents) })
            : t("orderCancelled.refund")}
        </Paragraph>
        {canReply && <Paragraph>{t("questions")}</Paragraph>}
      </>
    ),
  }),

  /** Staff cancelled some of the tickets of an order; the others stay valid (src/modules/orders/admin.ts). */
  ticketsCancelled: define({
    data: z.object({
      firstName: name,
      number: z.string().min(1).max(40),
      count: z.number().int().min(0),
      /** Extras that were cancelled, with the tickets or on their own (`count` 0). */
      extras: z.number().int().min(0).optional(),
      refundCents: z.number().int().positive().optional(),
      refundSoon: z.boolean().optional(),
      performanceCancelled: z.boolean().optional(),
      token: token.optional(),
    }),
    subject: ({ t, data }) =>
      t(
        data.performanceCancelled
          ? "performanceCancelled.subject"
          : data.count
            ? "ticketsCancelled.subject"
            : "ticketsCancelled.extrasSubject",
        { number: data.number },
      ),
    preview: ({ t, data }) =>
      data.performanceCancelled
        ? t("performanceCancelled.preview")
        : data.count
          ? t("ticketsCancelled.preview", { count: data.count })
          : t("ticketsCancelled.extras", { number: data.number, count: data.extras ?? 0 }),
    body: ({ brand, t, data, locale, appUrl, canReply }) => (
      <>
        <Heading>{t(data.count ? "ticketsCancelled.heading" : "ticketsCancelled.extrasHeading")}</Heading>
        <Paragraph>{t("greeting", { name: data.firstName })}</Paragraph>
        {data.count > 0 && (
          <Paragraph>
            {data.performanceCancelled
              ? t("performanceCancelled.partBody", { number: data.number, count: data.count })
              : t("ticketsCancelled.body", { number: data.number, count: data.count })}
          </Paragraph>
        )}
        {!!data.extras && <Paragraph>{t("ticketsCancelled.extras", { number: data.number, count: data.extras })}</Paragraph>}
        <Paragraph>
          {data.refundCents
            ? t(data.refundSoon ? "refundSoon" : "refunded", { amount: euros(locale, data.refundCents) })
            : t("ticketsCancelled.refund")}
        </Paragraph>
        {canReply && <Paragraph>{t("questions")}</Paragraph>}
        {data.token && (
          <Button brand={brand} href={`${appUrl}${ROUTES.order(data.token)}`}>
            {t("ticketsCancelled.button")}
          </Button>
        )}
      </>
    ),
  }),

  /** An order that was not paid in time (src/modules/orders/holds.ts, `expireCarts`). */
  orderExpired: define({
    data: z.object({
      firstName: name,
      number: z.string().min(1).max(40),
      eventSlug: z.string().min(1).max(100),
      subscriptionSlug: z.string().max(100).optional(),
    }),
    subject: ({ t, data }) => t("orderExpired.subject", { number: data.number }),
    preview: ({ t }) => t("orderExpired.preview"),
    body: ({ brand, t, data, organizationName, appUrl, canReply }) => (
      <>
        <Heading>{t("orderExpired.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.firstName })}</Paragraph>
        <Paragraph>{t("orderExpired.body", { number: data.number })}</Paragraph>
        <Paragraph>{canReply ? t("orderExpired.paidReply") : t("orderExpired.paid", { organization: organizationName })}</Paragraph>
        <Button
          brand={brand}
          href={`${appUrl}${data.subscriptionSlug ? ROUTES.publicSubscription(data.subscriptionSlug) : ROUTES.publicEvent(data.eventSlug)}`}
        >
          {t("orderExpired.button")}
        </Button>
      </>
    ),
  }),

  /** Last season's subscriber may keep their seats: the personal link (src/modules/subscriptions/renewals.ts). */
  subscriptionRenewal: define({
    data: z.object({ firstName: name, subscription: name, slug: z.string().min(1).max(100), until: z.string().min(1).max(100), token }),
    subject: ({ t, data }) => t("subscriptionRenewal.subject", { subscription: data.subscription }),
    preview: ({ t, data }) => t("subscriptionRenewal.preview", { until: data.until }),
    body: ({ brand, t, data, appUrl }) => (
      <>
        <Heading>{t("subscriptionRenewal.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.firstName })}</Paragraph>
        <Paragraph>{t("subscriptionRenewal.body", { subscription: data.subscription, until: data.until })}</Paragraph>
        <Button brand={brand} href={`${appUrl}${ROUTES.publicRenewal(data.slug, data.token)}`}>
          {t("subscriptionRenewal.button")}
        </Button>
        <Paragraph>{t("subscriptionRenewal.after")}</Paragraph>
      </>
    ),
  }),

  /** The date they have tickets for moved, or its venue changed (src/modules/orders/performance-moved.ts). */
  performanceMoved: define({
    data: z.object({
      firstName: name,
      number: z.string().min(1).max(40),
      eventTitle: z.string().max(300),
      /** Not shown: tells mails about two dates of one order apart (src/modules/orders/failed-mails.ts). */
      performanceId: z.uuid(),
      was: movedDetails,
      now: movedDetails,
      token: token.optional(),
    }),
    subject: ({ t, data }) => t("performanceMoved.subject", { event: data.eventTitle }),
    preview: ({ t, data }) => t("performanceMoved.now", { details: detailsText(data.now) }),
    body: ({ brand, t, data, appUrl, canReply }) => (
      <>
        <Heading>{t("performanceMoved.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.firstName })}</Paragraph>
        <Paragraph>{t("performanceMoved.body", { event: data.eventTitle, number: data.number })}</Paragraph>
        <Paragraph>{t("performanceMoved.was", { details: detailsText(data.was) })}</Paragraph>
        <Paragraph>{t("performanceMoved.now", { details: detailsText(data.now) })}</Paragraph>
        <Paragraph>{t("performanceMoved.tickets")}</Paragraph>
        {data.token && (
          <Button brand={brand} href={`${appUrl}${ROUTES.order(data.token)}`}>
            {t("performanceMoved.button")}
          </Button>
        )}
        {canReply && <Paragraph>{t("questions")}</Paragraph>}
      </>
    ),
  }),

  /** On the waiting list of a sold-out date: the page to go off it again (src/modules/waiting-list). */
  waitingJoined: define({
    data: waitingData,
    subject: ({ t, data }) => t("waitingJoined.subject", { event: data.eventTitle }),
    preview: ({ t }) => t("waitingJoined.preview"),
    body: ({ brand, t, data, appUrl }) => (
      <>
        <Heading>{t("waitingJoined.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.firstName })}</Paragraph>
        <Paragraph>{t("waitingJoined.body", { event: data.eventTitle, date: data.date, count: data.count })}</Paragraph>
        <Button brand={brand} href={`${appUrl}${ROUTES.publicWaiting(data.token)}`}>
          {t("waitingJoined.button")}
        </Button>
      </>
    ),
  }),

  /** Places came free: they are kept for this person for a while. */
  waitingOffer: define({
    data: waitingData.extend({ until: z.string().min(1).max(100), seats: z.array(seatLabel).max(50) }),
    subject: ({ t, data }) => t("waitingOffer.subject", { event: data.eventTitle }),
    preview: ({ t, data }) => t("waitingOffer.preview", { until: data.until }),
    body: ({ brand, t, data, appUrl }) => (
      <>
        <Heading>{t("waitingOffer.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.firstName })}</Paragraph>
        <Paragraph>{t("waitingOffer.body", { event: data.eventTitle, date: data.date, count: data.count, until: data.until })}</Paragraph>
        {data.seats.length > 0 && (
          <Paragraph>
            {t("waitingOffer.seats", {
              seats: data.seats
                .map((s) =>
                  s.groupKind === "table"
                    ? t("waitingOffer.tableSeat", { table: s.groupLabel, seat: s.label })
                    : t("waitingOffer.rowSeat", { row: s.groupLabel, seat: s.label }),
                )
                .join("; "),
            })}
          </Paragraph>
        )}
        <Button brand={brand} href={`${appUrl}${ROUTES.publicWaiting(data.token)}`}>
          {t("waitingOffer.button")}
        </Button>
        <Paragraph>{t("waitingOffer.after")}</Paragraph>
      </>
    ),
  }),

  /** The offer was not taken in time: the places go to the next. */
  waitingOver: define({
    data: waitingData.omit({ token: true, count: true }).extend({ eventSlug: z.string().min(1).max(100) }),
    subject: ({ t, data }) => t("waitingOver.subject", { event: data.eventTitle }),
    preview: ({ t }) => t("waitingOver.preview"),
    body: ({ brand, t, data, appUrl }) => (
      <>
        <Heading>{t("waitingOver.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.firstName })}</Paragraph>
        <Paragraph>{t("waitingOver.body", { event: data.eventTitle, date: data.date })}</Paragraph>
        <Button brand={brand} href={`${appUrl}${ROUTES.publicEvent(data.eventSlug)}`}>
          {t("waitingOver.button")}
        </Button>
      </>
    ),
  }),

  /**
   * To staff who may refund: money came in for an order that no longer has what was paid for (it ran out, its seats
   * went to someone else). No tickets were made; a person settles it (src/modules/payments/payments.ts).
   */
  paymentNeedsAttention: define({
    data: z.object({ name, number: z.string().min(1).max(40), amountCents: z.number().int().positive(), orderId: z.uuid() }),
    subject: ({ t, data }) => t("paymentNeedsAttention.subject", { number: data.number }),
    preview: ({ t, data, locale }) => t("paymentNeedsAttention.preview", { amount: euros(locale, data.amountCents) }),
    body: ({ brand, t, data, locale, appUrl }) => (
      <>
        <Heading>{t("paymentNeedsAttention.heading")}</Heading>
        <Paragraph>{t("greeting", { name: data.name })}</Paragraph>
        <Paragraph>{t("paymentNeedsAttention.body", { number: data.number, amount: euros(locale, data.amountCents) })}</Paragraph>
        <Paragraph>{t("paymentNeedsAttention.todo")}</Paragraph>
        <Button brand={brand} href={`${appUrl}${ROUTES.adminOrder(data.orderId)}`}>
          {t("paymentNeedsAttention.button")}
        </Button>
      </>
    ),
  }),

  /** Invite to the admin (src/modules/staff/invites.ts). */
  staffInvite: define({
    data: z.object({
      inviterName: name,
      role: z.partialRecord(z.enum(LOCALES), z.string().max(200)),
      token,
      days: z.number().int().positive(),
    }),
    subject: ({ t, organizationName }) => t("staffInvite.subject", { organization: organizationName }),
    preview: ({ t, data, organizationName }) => t("staffInvite.preview", { inviter: data.inviterName, organization: organizationName }),
    body: ({ brand, t, locale, data, organizationName, appUrl }) => (
      <>
        <Heading>{t("staffInvite.heading", { organization: organizationName })}</Heading>
        <Paragraph>
          {t("staffInvite.body", {
            inviter: data.inviterName,
            organization: organizationName,
            role: roleName(locale, data.role),
          })}
        </Paragraph>
        <Button brand={brand} href={`${appUrl}${ROUTES.invite(data.token)}`}>
          {t("staffInvite.button")}
        </Button>
        <Paragraph>{t("staffInvite.expires", { days: data.days })}</Paragraph>
      </>
    ),
  }),
};

export type EmailTemplate = keyof typeof templates;
export type EmailData<T extends EmailTemplate> = (typeof templates)[T] extends Template<infer D> ? D : never;

export function isEmailTemplate(value: string): value is EmailTemplate {
  return Object.hasOwn(templates, value);
}

/** The data checked against the template's schema; throws a ZodError when it does not fit. */
export function parseEmailData<T extends EmailTemplate>(template: T, data: unknown): EmailData<T> {
  return (templates[template].data as z.ZodType<EmailData<T>>).parse(data);
}
