// The way into src/modules/events (design doc 03 §event; pages /dashboard/tickets/events). Events, their
// publishing and shared types: ./events.ts; performances: ./performances.ts; ticket types:
// ./ticket-types.ts; plans and seats: ./seating.ts; row locks: ./locks.ts.

export {
  createEvent,
  deleteEvent,
  duplicateEvent,
  findEventBySlug,
  getEvent,
  listEvents,
  slugAvailable,
  updateEvent,
  type Description,
  type EventDetail,
  type Performance,
} from "./events";
export { changeEventStatus, getPublishCheck } from "./publish";
export type { EventZone } from "./seating";
export { createPerformance, createTimeSlots, deletePerformance, eventChoices, type PlanChoice, updatePerformance } from "./performances";
export { getNameCard, saveNameCard } from "./name-card";
export {
  createTicketType,
  deleteTicketType,
  reorderTicketTypes,
  type TicketType,
  type TicketTypeInput,
  updateTicketType,
} from "./ticket-types";
export { createExtra, deleteExtra, type Extra, type ExtraForSale, type ExtraInput, extrasForSale, listExtras, updateExtra } from "./extras";
export { listTicketLimits, saveTicketLimits, type TicketLimit } from "./ticket-limits";
export {
  findPublicEvent,
  findPublicPerformanceId,
  listPublicEvents,
  type PublicEvent,
  type PublicFlexPass,
  type PublicPerformance,
} from "./public";
export { blockSeats, getPerformanceSeats, MAX_BLOCK_REASON, type PerformanceSeats, renewSeating, unblockSeats } from "./seating";
export { findPublicPerformance, type PublicPerformancePage, seatStateSnapshot, type ZonePrice } from "./public-performance";
export { type CheckoutPage, type CheckoutTicketType, findCheckoutPage } from "./public";
