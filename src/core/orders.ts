// Orders ("bestellingen", design doc 03 §5) and holding seats in a basket (design doc 02 §2.9, design doc 05 §3).

export const ORDER_STATUSES = ["cart", "pending_payment", "confirmed", "expired", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** The statuses of an order that was placed: everything but a basket. */
export const PLACED_STATUSES = ORDER_STATUSES.filter((s) => s !== "cart") as [Exclude<OrderStatus, "cart">, ...never[]];

export const ORDER_CHANNELS = ["online", "box_office", "admin"] as const;
export type OrderChannel = (typeof ORDER_CHANNELS)[number];

export const ORDER_LINE_KINDS = ["ticket", "product", "membership_fee", "donation", "fee"] as const;

/** How long seats stay held after the first click, when the organization did not choose. */
export const DEFAULT_SEAT_HOLD_MINUTES = 10;
export const MIN_SEAT_HOLD_MINUTES = 2;
export const MAX_SEAT_HOLD_MINUTES = 60;

/** Places in one order when the event does not say otherwise (and never more than this). */
export const DEFAULT_MAX_TICKETS_PER_ORDER = 10;
export const MAX_TICKETS_PER_ORDER = 50;

/** When a basket started now stops holding its seats. */
export const holdDeadline = (now: Date, minutes: number): Date => new Date(now.getTime() + minutes * 60_000);

/** A hold is over at the moment of its deadline. */
export const holdExpired = (expiresAt: Date | null, now: Date): boolean => expiresAt !== null && expiresAt <= now;

/** Whether anyone can take a seat: free, or in a basket whose time is over (unless it goes back to who it is kept for). */
export const seatFree = (s: { status: string; holdExpiresAt: Date | null; blockReason: string | null }, now: Date): boolean =>
  s.status === "available" || (s.status === "held" && holdExpired(s.holdExpiresAt, now) && s.blockReason === null);

/** The limit for one order of an event, `maxTicketsPerOrder` being the event's own choice. */
export const ticketLimit = (eventMax: number | null): number => Math.min(eventMax ?? DEFAULT_MAX_TICKETS_PER_ORDER, MAX_TICKETS_PER_ORDER);

/**
 * How many of one ticket type a buyer can have, with `held` of them in the basket now. `inBasket` counts everybody in it,
 * `freePlaces` (null = unlimited) what is left next to it. The server decides (`setPlaces`); this keeps the buttons honest.
 */
export function mostTickets(p: {
  persons: number;
  maxPerOrder: number | null;
  held: number;
  inBasket: number;
  ticketLimit: number;
  freePlaces: number | null;
}): number {
  const more = Math.floor(Math.min(p.ticketLimit - p.inBasket, p.freePlaces ?? Infinity) / p.persons);
  return Math.max(p.held, Math.min(p.held + more, p.maxPerOrder ?? Infinity));
}

/** The cookie that holds a buyer's basket token (httpOnly: pages never read it). */
export const CART_COOKIE = "lidmaat.cart";

export const TICKET_STATUSES = ["valid", "cancelled"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

// What scanning a ticket at the door came to (design doc 03 §7, design doc 12 M5.1). Every result is stored in
// `check_in`, except `invalid`: an unresolvable scan has no ticket to reference.
export const CHECK_IN_RESULTS = [
  "ok",
  "duplicate",
  "invalid",
  "wrong_performance",
  "cancelled",
  "outside_hours",
  "reentry",
  "no_visits_left",
] as const;
export type CheckInResult = (typeof CHECK_IN_RESULTS)[number];

// `out` is for leaving in the break and coming back (later, design doc 03 §7); v1 only scans `in`.
export const CHECK_IN_DIRECTIONS = ["in", "out"] as const;

/** The readable number of an order: 2026-000123 (the year it was placed, then a running count). */
export const orderNumber = (year: number, count: number): string => `${year}-${String(count).padStart(6, "0")}`;

/** The shape of an order's (and a basket's) secret: 43 random characters, to refuse nonsense before the database is asked. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** The name on a ticket: room for a buyer's first and last name (80 each). */
export const MAX_ATTENDEE_NAME_LENGTH = 161;
