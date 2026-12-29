/**
 * Every error code the API can answer with, declared once: its HTTP status and an English
 * detail for people reading logs or the raw response. Pages translate the code (errors.<code>
 * in the message files); one code has exactly one status.
 */
export const ERRORS = {
  // Anything the API refuses before a domain rule gets a say.
  invalid_request: [400, "The request is not valid; see errors."],
  invalid_crop: [400, "The crop area does not fit the image."],
  unsupported_file_type: [400, "Upload a JPEG, PNG, WebP or SVG image."],
  not_signed_in: [401, "Sign in first."],
  forbidden: [403, "Not allowed."],
  not_staff: [403, "This account has no access to the admin."],
  missing_permission: [403, "You do not have the permission for this."],
  origin_not_allowed: [403, "Cross-origin request with cookies refused."],
  not_found: [404, "No such route."],
  method_not_allowed: [405, "Method not allowed."],
  payload_too_large: [413, "The request body is too large."],
  unsupported_media_type: [415, "Unsupported media type."],
  // Any other 4xx the framework answers itself; the response carries the real status.
  http_error: [400, "The request could not be handled."],
  too_many_requests: [429, "Too many requests. Wait a moment and try again."],
  too_many_streams: [429, "Too many live connections. Close a few pages and try again."],
  too_many_held: [429, "Too many tickets are held from this network right now. Finish or let go of a basket first."],
  internal_error: [500, "Something went wrong on our side."],
  database_unavailable: [503, "The database is not reachable."],
  shutting_down: [503, "The server is restarting. Try again in a moment."],
  worker_late: [503, "Background jobs (mail, ending baskets) have not run for a while."],
  pdf_busy: [503, "Many PDFs are being made right now. Try again in a moment."],
  mail_late: [503, "Mails are not going out: one has been waiting for more than 15 minutes."],

  // First start.
  already_set_up: [409, "This instance is already set up."],
  not_set_up: [409, "This instance is not set up yet."],
  setup_code_unavailable: [503, "Set SETUP_TOKEN or restart the server for a new setup code."],
  too_many_attempts: [429, "Too many wrong setup codes. Try again later or restart the server."],
  invalid_setup_code: [401, "The setup code is missing or wrong."],

  // Staff.
  staff_not_found: [404, "No staff member with this id."],
  invite_not_found: [404, "No open invite with this id."],
  invite_invalid: [404, "This invite link does not work (anymore)."],
  cannot_change_self: [409, "You cannot change your own role or access."],
  last_admin: [409, "There must always be at least one admin."],
  owner_protected: [409, "The owner's role and access cannot be changed; the owner can hand ownership over first."],
  not_owner: [403, "Only the owner can hand ownership over."],
  owner_must_be_admin: [409, "Only an admin can become the owner."],
  not_allowed: [403, "Your own access changed: you can no longer manage staff."],
  already_staff: [409, "This address already has access to the admin."],
  email_taken: [409, "This e-mail address already has an account."],
  wrong_account: [403, "Sign in with the invited address to accept."],
  role_not_found: [404, "No such role."],
  role_fixed: [409, "The admin role always has every permission: it cannot be changed or removed."],
  role_own: [409, "You cannot change or remove a role you have yourself; someone else has to."],
  role_in_use: [409, "Someone has this role, or an open invite gives it: give them another role first."],
  permission_not_yours: [403, "You can only give or take away permissions you have yourself."],

  // Venues, seating plans, seasons.
  venue_not_found: [404, "No such (active) venue."],
  venue_name_taken: [409, "Another active venue has this name."],
  venue_in_use: [409, "Seating plans or performances use this venue: archive it instead."],
  seating_plan_not_found: [404, "No such seating plan."],
  revision_conflict: [409, "Someone else saved this plan in the meantime; reload it."],
  seating_plan_in_use: [409, "Performances use this seating plan."],
  import_failed: [400, "The file could not be read as a seating plan; see errors."],
  discount_not_found: [404, "No such discount."],
  discount_code_taken: [409, "Another discount already has this code."],
  discount_target_not_found: [409, "An event, subscription or ticket type the discount is for does not exist (any more)."],
  discount_code_rejected: [
    409,
    "The discount code does not count for this order. `errors[0].message` says why: `not_found`, `not_yet`, `over`, `used_up`, `other_tickets`, `min_tickets:N` or `min_dates:N`.",
  ],
  season_not_found: [404, "No such season."],
  season_overlap: [409, "Overlaps with another season."],
  season_dates: [400, "The season ends before it starts."],
  season_in_use: [409, "Events belong to this season."],

  // Events. A missing thing in the path is `*_not_found` (404), a missing reference in the body `*_invalid` (400).
  event_not_found: [404, "No such event."],
  performance_not_found: [404, "No such performance."],
  ticket_type_not_found: [404, "No such ticket type."],
  slug_taken: [409, "Another event uses (or used) this slug."],
  event_not_draft: [409, "Only possible while the event is a draft."],
  season_invalid: [400, "This season no longer exists, choose another."],
  venue_invalid: [400, "This venue no longer exists or is archived, choose another."],
  seating_plan_invalid: [400, "This seating plan no longer exists, choose another."],
  seating_plan_other_venue: [400, "The seating plan belongs to another venue than the performance."],
  seating_plan_frozen: [409, "Seats of this performance are in a basket or sold: its seating plan and venue cannot change."],
  performance_places_sold: [409, "Places of this performance are sold or in a basket: it cannot get a seating plan."],
  capacity_below_taken: [409, "More free places are sold or in a basket than this capacity: the message holds how many."],
  event_has_orders: [409, "There are orders or baskets: no going back to draft or removing. Close the sales or cancel the date."],
  seating_plan_not_ready: [409, "The seating plan has issues; fix them in the editor first."],
  seating_not_frozen: [409, "This date has no seating plan to block seats in."],
  seats_taken: [409, "Seats are in a basket or sold; the plan cannot be renewed."],
  performance_exists: [409, "The event already has a performance at this time."],
  performance_times: [400, "The end is before the start, or the doors open after it."],
  capacity_with_plan: [400, "Free places are not sold next to a seating plan: leave the capacity empty."],
  ticket_type_dates_invalid: [400, "Choose dates of this event, each one once."],
  ticket_type_date_sold: [409, "Tickets of this type are sold or in a basket for a date that would be removed."],
  pass_dates_invalid: [400, "A pass needs at least two chosen dates, all without numbered seats."],
  pass_sold: [409, "Tickets of this type are sold or in a basket: whether it is a pass, and a pass's dates, can no longer change."],
  performance_in_pass: [409, "This date is part of a pass, which has no numbered seats: take it out of the pass first."],
  capacity_required: [400, "Say how many places there are, or send null for unlimited: this change would leave the capacity empty."],
  description_invalid: [400, "The description is not a document, or uses an image that is not an event upload."],
  image_invalid: [400, "Not an upload with purpose image."],
  status_transition_invalid: [409, "This status change is not possible from the current status."],
  publish_blocked: [409, "The event is not ready to publish; see errors."],
  ticket_types_mismatch: [400, "Send every ticket type of the event, each once."],
  price_required: [400, "A fixed price needs an amount of at least 1 cent."],
  price_not_allowed: [400, "A free ticket type has no price."],
  price_too_high: [400, "The price is too high."],
  early_price_invalid: [400, "An early price is lower than the price, and lasts until a date, for a number of tickets, or both."],
  persons_invalid: [400, "A ticket is for 1 to 20 persons."],
  visits_invalid: [400, "A card is for 2 to 100 visits, by one person."],
  flex_dates_invalid: [
    400,
    "A flex pass is for 2 to 20 dates, for one person, and is sold on at least that many. It has no numbered seats.",
  ],
  flex_choice_invalid: [400, "Choose as many different dates as the flex pass is for, all of them dates it is sold on."],
  time_slots_invalid: [400, "Choose times that give 1 to 100 slots."],
  waiting_list_closed: [409, "This date has no waiting list now: there are places left, or it is not for sale."],
  waiting_list_not_found: [404, "No such place on a waiting list."],
  waiting_list_no_offer: [409, "There is no offer (any more) for this place on the waiting list."],
  ticket_type_persons_sold: [
    409,
    "Tickets of this type are sold or in a basket: for how many persons, visits or dates one is can no longer change.",
  ],
  ticket_limit_types_invalid: [400, "A shared limit is for at least two ticket types of the event, each one once."],
  extra_not_found: [404, "No such extra."],
  extra_has_orders: [409, "This extra was ordered: switch it off instead."],
  min_above_max: [400, "The minimum per order is above the maximum."],
  zone_price_invalid: [400, "A zone price is not allowed: free ticket types can only be not for sale in a zone."],

  // Subscriptions: one seat on a list of dates.
  subscription_not_found: [404, "No such subscription."],
  subscription_dates_invalid: [400, "Choose at least two dates, each one once, all with the same seating plan."],
  subscription_period: [400, "The sales end before they start."],
  subscription_has_orders: [
    409,
    "There are orders, baskets or renewals: the dates and the rates in use stay, and the subscription cannot be deleted or go back to draft.",
  ],
  subscription_not_ready: [409, "To publish, it needs a rate, and dates that are still to come of events that are published."],
  subscription_not_on_sale: [409, "This subscription cannot be ordered now."],
  performance_in_subscription: [409, "This date is part of a subscription: take it out of the subscription first."],
  renewal_invalid: [
    400,
    "Choose another subscription in the same seating plan, and a last day that is still to come and before the first date. Once started, only the last day can change.",
  ],
  renewal_not_found: [404, "This renewal link does not work (anymore)."],
  renewal_closed: [409, "The time to renew is over, or this link was used for an order already."],

  // Baskets and holding seats (design doc 02 §2.9). The seats a refusal is about are in `errors`, by seat key.
  no_seats_chosen: [400, "Choose at least one seat."],
  seat_not_found: [400, "A chosen seat does not exist at this performance."],
  seat_taken: [409, "A chosen seat is in another basket or sold; nothing was held."],
  single_seat: [
    422,
    "The choice would leave a single seat free between taken seats; a better choice exists. The seats left alone are in `errors`.",
  ],
  places_not_for_sale: [409, "This performance has no free places, or no ticket type sells them."],
  places_not_available: [409, "Not that many places are left; nothing changed. `errors[0].message` says how many are."],
  seat_not_for_sale: [409, "No ticket type sells a chosen seat."],
  performance_not_on_sale: [409, "Tickets for this performance cannot be ordered now."],
  cart_full: [409, "The basket would hold more tickets than one order may have."],
  cart_other_event: [409, "A basket holds tickets of one event: finish or empty it first."],
  cart_not_found: [404, "The basket does not exist (anymore): its time may be over."],
  cart_empty: [409, "The basket holds nothing to order."],

  // Paying (design doc 02 §2.10).
  order_not_found: [404, "No such order."],
  order_not_payable: [409, "This order cannot be paid (anymore): it is paid already, or its time is over."],
  payments_unavailable: [503, "Online payment is not set up on this instance."],
  amount_too_low: [409, "The total is less than the payment provider takes for one payment (`errors[0].message`, in cents)."],
  payment_provider_error: [502, "The payment provider did not accept the payment; try again in a moment."],
  webhook_invalid: [400, "The callback is not genuine or cannot be read."],
  order_not_cancellable: [409, "Only an order that waits for payment or is confirmed can be cancelled."],
  attendee_names_required: [400, "A ticket type in this order needs a name for every ticket."],
  ticket_not_renameable: [409, "The name on this ticket cannot be changed (anymore)."],
  ticket_not_cancellable: [409, "A chosen ticket is not a valid ticket of this order (or the order has no tickets yet)."],
  family_ticket_whole: [409, "The tickets of one family ticket are only cancelled together."],
  payment_not_found: [404, "No such payment on this order."],
  refund_too_high: [
    409,
    "More than can be paid back: only a paid payment, and a confirmed order keeps its total; `errors[0].message` is the most that can go back, in cents.",
  ],
  refund_not_found: [404, "No such refund on this order."],
  refund_not_stuck: [
    409,
    "Only a refund through the provider that is still pending, and that the provider has not answered about for a while, can be settled by hand.",
  ],
  order_not_confirmed: [409, "Only a confirmed order has tickets to send."],
  mail_unavailable: [409, "This order was made before its secret was kept, so no mail with its link can be made."],
  mail_not_found: [404, "No such mail about this order, or nothing was kept to show it (mails sent before the preview existed)."],
  name_card_missing: [404, "This event has no name card design yet."],
  payment_provider_not_found: [404, "No such payment provider."],
  payment_provider_incomplete: [
    409,
    "Fill in all settings of the provider before switching it on; `errors[0].path` is the first one missing.",
  ],
  payment_provider_in_use: [
    409,
    "This provider still has a payment that is open, pending or needs attention: settle those before switching between test and live.",
  ],
  payment_being_checked: [409, "The previous payment is not settled with the provider yet; it is being checked. Try again in a moment."],
  price_changed: [
    409,
    "The prices changed since the buyer saw them: the total is now different. `errors[0].path` is `totalCents`, `message` the new total in cents. Show it and let the buyer confirm again.",
  ],
  ticket_type_not_available: [409, "A chosen ticket type does not exist or is not sold for that seat; `errors[].path` is the seat key."],
  family_ticket_incomplete: [
    409,
    "A family ticket is for a fixed number of seats on one date and at one price; `errors[0].path` is the ticket type, `message` the number of seats.",
  ],
  extra_not_available: [409, "Not that many of an extra are left (or allowed per order); `errors[0].message` says how many are."],
  ticket_type_limit: [
    409,
    "A ticket type has a minimum or maximum per order or performance; `errors[0].path` is the type, `message` is `min:N` or `max:N`.",
  ],
} as const;

export type ErrorCode = keyof typeof ERRORS;

/** One thing wrong in the request: the field (or what else it concerns) and why. */
export type FieldProblem = { path: string; message: string };

/** An RFC 9457 problem document, as the API sends it (design doc 02 §2.20). */
export type Problem = {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  errors?: FieldProblem[];
};

/**
 * What the domain modules throw on purpose: a stable `code` and no HTTP in it. The API turns
 * it into a problem response with the status and detail from ERRORS. `problems` lists the
 * fields or parts that are wrong, e.g. what blocks publishing.
 */
export class DomainError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly problems: FieldProblem[] = [],
  ) {
    super(code);
    this.name = "DomainError";
  }
}
