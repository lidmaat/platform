/** The name of the software, as opposed to the organization that runs it. */
export const PRODUCT_NAME = "Lidmaat";

// How long text the forms and the API accept. One place, so an input's `maxLength` and the
// schema that checks it cannot drift apart.

/** A person, venue or seating plan name. */
export const MAX_NAME_LENGTH = 100;
/** The organization's name, and titles and labels the organization writes (per language). */
export const MAX_TITLE_LENGTH = 200;
/** Free notes. */
export const MAX_NOTES_LENGTH = 2000;
export const MAX_URL_LENGTH = 500;
/** Why seats are blocked. */
export const MAX_BLOCK_REASON = 100;
/** Parts of an address. */
export const ADDRESS_LIMITS = { street: 200, postalCode: 20, city: 100 } as const;

/** Shared by the auth config (server) and the password forms (client). */
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

/** Failed confirmations sent again per click, at most: a click after a long outage does not flood the mail server or the request. */
export const MAX_RESEND_AT_ONCE = 200;

// The pages of the app, so a path is written once (links, redirects, tests). Their folders are
// under src/app; Next.js checks `PageProps<"…">` against those.
export const ROUTES = {
  setup: "/setup",
  // Everything behind a login lives under /dashboard (design doc 14 §4), so the top level stays free for the
  // organization's own site. After /dashboard/ comes the part of Lidmaat (tickets, settings, later members),
  // except auth (signing in) and account (your own profile).
  dashboard: "/dashboard",
  login: "/dashboard/auth/login",
  forgotPassword: "/dashboard/auth/forgot-password",
  resetPassword: (token: string) => `/dashboard/auth/reset-password/${encodeURIComponent(token)}`,
  invite: (token: string) => `/dashboard/auth/invite/${encodeURIComponent(token)}`,
  account: "/dashboard/account",
  // Settings and its tabs: the organization, payments, accounts, roles, seasons, the scan choice and the audit trail.
  settings: "/dashboard/settings",
  settingsPayments: "/dashboard/settings/payments",
  accounts: "/dashboard/settings/accounts",
  roles: "/dashboard/settings/roles",
  seasons: "/dashboard/settings/seasons",
  settingsScan: "/dashboard/settings/scan",
  audit: "/dashboard/settings/audit",
  // Category "Tickets": everything with a place to book (events, orders, venues).
  tickets: "/dashboard/tickets",
  scan: "/dashboard/tickets/scan",
  kassa: "/dashboard/tickets/kassa",
  orders: "/dashboard/tickets/orders",
  adminOrder: (id: string) => `/dashboard/tickets/orders/${id}`,
  venues: "/dashboard/tickets/venues",
  events: "/dashboard/tickets/events",
  // An event and its tabs (overview, orders, settings), and one date of it with its own tabs (design doc 05 §7).
  event: (slug: string) => `/dashboard/tickets/events/${slug}`,
  eventOrders: (slug: string) => `/dashboard/tickets/events/${slug}/orders`,
  eventWaitingList: (slug: string) => `/dashboard/tickets/events/${slug}/waiting-list`,
  eventExtras: (slug: string) => `/dashboard/tickets/events/${slug}/extras`,
  eventSettings: (slug: string) => `/dashboard/tickets/events/${slug}/settings`,
  eventNameCard: (slug: string) => `/dashboard/tickets/events/${slug}/name-card`,
  eventDate: (slug: string, date: string) => `/dashboard/tickets/events/${slug}/${date}`,
  eventDateGuests: (slug: string, date: string) => `/dashboard/tickets/events/${slug}/${date}/guests`,
  eventDateSeats: (slug: string, date: string) => `/dashboard/tickets/events/${slug}/${date}/seats`,
  eventDateSell: (slug: string, date: string) => `/dashboard/tickets/events/${slug}/${date}/sell`,
  // Subscriptions: one seat on a list of dates, also of several events.
  subscriptions: "/dashboard/tickets/subscriptions",
  subscriptionNew: "/dashboard/tickets/subscriptions/new",
  subscription: (slug: string) => `/dashboard/tickets/subscriptions/${slug}`,
  subscriptionSell: (slug: string) => `/dashboard/tickets/subscriptions/${slug}/sell`,
  // Discounts, by themselves or with a code.
  discounts: "/dashboard/tickets/discounts",
  discountNew: "/dashboard/tickets/discounts/new",
  discount: (id: string) => `/dashboard/tickets/discounts/${id}`,
  venue: (id: string) => `/dashboard/tickets/venues/${id}`,
  seatingPlan: (id: string) => `/dashboard/tickets/seating-plans/${id}`,
  seatingPlanEdit: (id: string) => `/dashboard/tickets/seating-plans/${id}/edit`,
  publicEvent: (slug: string) => `/e/${slug}`,
  publicPerformance: (slug: string, date: string) => `/e/${slug}/${date}`,
  /** `day` (YYYY-MM-DD): the time slots of that day. */
  publicCalendar: (slug: string, day?: string) => `/e/${slug}/calendar${day ? `?day=${day}` : ""}`,
  publicCheckout: (slug: string) => `/e/${slug}/checkout`,
  publicSubscription: (slug: string) => `/s/${slug}`,
  publicSubscriptionCheckout: (slug: string) => `/s/${slug}/checkout`,
  /** Keeping last season's seats, by the secret of the mail. */
  publicRenewal: (slug: string, token: string) => `/s/${slug}/renew/${token}`,
  /** A place on a waiting list, by its secret. */
  publicWaiting: (token: string) => `/w/${token}`,
  /** Asking for the tickets again with only an e-mail address. */
  lostTickets: "/lost-tickets",
  /** The buyer's order, by its secret (design doc 05 §2). */
  order: (token: string) => `/t/${token}`,
  /** The tickets of that order as one PDF (the API serves it). */
  orderTicketsPdf: (token: string) => `/api/v1/orders/${token}/tickets.pdf`,
  /** Files about one date for the staff: the guest list and the name cards (the API serves them). */
  guestsCsv: (performanceId: string, locale: string) => `/api/v1/performances/${performanceId}/guests.csv?locale=${locale}`,
  nameCardsPdf: (performanceId: string) => `/api/v1/performances/${performanceId}/name-cards.pdf`,
} as const;

/**
 * Where "order tickets" of an event leads: straight to the performance when there is only one
 * to order (design doc 05 §3: with one date the calendar is skipped), else to the calendar.
 */
export function orderHref(eventSlug: string, performances: readonly { slug: string; sale: string }[]): string {
  const open = performances.filter((p) => p.sale === "open");
  return open.length === 1 ? ROUTES.publicPerformance(eventSlug, open[0]!.slug) : ROUTES.publicCalendar(eventSlug);
}
