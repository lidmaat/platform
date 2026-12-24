// The waiting list of a sold-out date: places that come free are offered to whoever waited longest and wants no more than there are.

/** `offered`: a basket holds their places for a while. `expired`: they did not take the offer. `left`: they went off the list. */
export const WAITING_STATUSES = ["waiting", "offered", "expired", "left"] as const;
export type WaitingStatus = (typeof WAITING_STATUSES)[number];

/** Tickets of a type; a family ticket is one. */
export type WantedTickets = { ticketTypeId: string; quantity: number }[];

/** Who gets the next offer when `free` places can be had, of those waiting in the order they came; null when nobody fits. */
export const nextInLine = <T extends { quantity: number }>(waiting: readonly T[], free: number): T | null =>
  waiting.find((w) => w.quantity <= free) ?? null;

/** Until when an offer made now counts: so many hours, but never after the sales end. */
export const offerUntil = (now: Date, hours: number, salesEnd: Date): Date =>
  new Date(Math.min(now.getTime() + hours * 3600_000, salesEnd.getTime()));
