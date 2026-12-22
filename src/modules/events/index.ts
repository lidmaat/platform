// The way into src/modules/events (design doc 03 §event; pages /dashboard/tickets/events). Events, their
// publishing and shared types: ./events.ts; performances: ./performances.ts; ticket types:
// ./ticket-types.ts; plans and seats: ./seating.ts; row locks: ./locks.ts.

export {
  changeEventStatus,
  createEvent,
  deleteEvent,
  duplicateEvent,
  findEventBySlug,
  getEvent,
  getPublishCheck,
  listEvents,
  updateEvent,
  type Description,
  type EventDetail,
  type EventPatch,
  type EventSummary,
  type Performance,
  type PerformanceInput,
} from "./events";
export type { EventZone } from "./seating";
export { createPerformance, deletePerformance, eventChoices, type PlanChoice, updatePerformance } from "./performances";
export { getNameCard, saveNameCard, type NameCard } from "./name-card";
export {
  createTicketType,
  deleteTicketType,
  reorderTicketTypes,
  type TicketType,
  type TicketTypeInput,
  updateTicketType,
} from "./ticket-types";
export { findPublicEvent, findPublicPerformanceId, listPublicEvents, type PublicEvent, type PublicPerformance } from "./public";
export { blockSeats, getPerformanceSeats, MAX_BLOCK_REASON, type PerformanceSeats, renewSeating, unblockSeats } from "./seating";
export { findPublicPerformance, type PublicPerformancePage, seatStateSnapshot, type ZonePrice } from "./public-performance";
export { type CheckoutPage, type CheckoutTicketType, findCheckoutPage } from "./public-checkout";
