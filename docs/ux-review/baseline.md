# Baseline before the redesign (2026-12-28)

⚠️ DEGRADED: single-context (one reviewer did both assessments, no separate sub-agents)

Checked on commit `e0858c6` with demo data, in Dutch, in Chromium at 1280 and 390 px wide. Screenshots: `before/<name>-desktop.jpg` and `before/<name>-mobile.jpg`. The logged-in pages and `setup` belong to "other", the rest is public.

## Pages and states

**Public:** home, home-language-menu, home-empty, event, event-numbered, event-sold-out, event-passes, event-timeslots, calendar, calendar-passes, calendar-days, calendar-timeslots, seats-empty, seats-chosen, seats-taken-error, seats-finder (dialog), places-empty, places-chosen, places-passes, performance-cancelled, waiting-form, waiting-place, checkout-empty, checkout, checkout-errors, checkout-other-event, checkout-load-error, order-confirmed, order-seats, order-pending, order-expired, order-cancelled, order-pay-qr (test payment screen), subscription, subscription-not-started, subscription-checkout-empty, renewal, error-page, 404.

**Other:** login, login-error, forgot-password, reset-password (invalid link), invite, setup, dashboard, dashboard-404, account, events, events-new-dialog, event-overview, event-orders, event-waiting, event-extras, event-settings, event-name-card, date-hall, date-guests, date-seats, date-sell, orders, order-detail, scan, kassa, venues, venue, seating-plan, seating-editor, subscriptions, subscription-new, subscription-detail, subscription-sell, discounts, discount-new, discount, settings, settings-payments, settings-accounts, settings-roles, settings-seasons, settings-audit.

**Not captured yet**
- `global-error`: only shows when the root layout itself fails. Read in the code.
- Checkout after the time ran out, a failed payment, a waiting list offer, an order with extras or with names to change.
- Loading states, and every page in English.
- Login with two-step code, valid password reset link, the running scanner (needs a camera), most admin dialogs.
- Payment through a real provider (needs keys).
- `/test`, a developer page for live updates.

## Critique of the public pages

| # | Heuristic | Score | Main issue |
|---|---|---|---|
| 1 | Visibility of system status | 3 | Timer and basket are clear, progress through the order is not shown |
| 2 | Match with the real world | 3 | The error page tells buyers to look in the "serverlog" |
| 3 | User control and freedom | 3 | No fixed menu, only a back link |
| 4 | Consistency and standards | 2 | Dates are links but look like plain text |
| 5 | Error prevention | 3 | Sold-out shows still say "Tickets bestellen" |
| 6 | Recognition rather than recall | 2 | The language choice is an unexplained icon |
| 7 | Flexibility and efficiency | 3 | An extra calendar page after the event page |
| 8 | Aesthetic and minimalist design | 2 | Same white boxes everywhere, prices shown twice |
| 9 | Error recovery | 3 | Good field errors, weak error page |
| 10 | Help | 2 | Little help on the seat page |
| | **Total** | **26/40** | |

What works: calm and consistent, everything reflows at 320 px, the basket always shows the time left.

## Audit

| Area | Score | Note |
|---|---|---|
| Accessibility | 3/4 | axe finds little, reading the accessibility tree finds more |
| Performance | 3/4 | Judged from the code, not measured |
| Theming | 3/4 | Good color tokens, no dark mode |
| Responsive | 3/4 | No page wider than the screen, many controls 32 to 36 px high |
| Implementation | 3/4 | Impeccable detector: 0 findings in the source. Not run on rendered pages |
| **Total** | **15/20** | |

axe-core findings: no h1 on login, login-error, forgot-password, reset-password, invite and setup. No page title on the public error page. Content outside a landmark in the open language menu.

## Problems to fix, most serious first

1. **Seat advice depends on sight.** After a poor choice the screen reader says "De gestippelde plaatsen zijn een betere keuze" without naming those seats.
2. **No list of seats.** A screen reader meets 112 separate seat buttons. The only other way is the seat finder, which does not let you choose exact seats.
3. **A cancelled date looks bookable.** It still says "Nog 100 plaatsen beschikbaar" and shows ticket counters.
4. **A sold-out event still has "Tickets bestellen"** as main button. The waiting list is one page further.
5. **Dates on the event page do not look clickable.** The underline only shows on hover.
6. **Calendar:** 28 boxes for 3 dates, an empty list in every empty day, "ma" and "di" as spoken column names. On a phone the "Geannuleerd" label sticks out of its cell.
7. **Weak keyboard focus on buttons.** The focus ring has 2.4:1 contrast with the page.
8. **Order page:** the order lines come before the tickets, so with 10 seats the QR codes are far down. All QR images have the same description and tickets have no heading or number.
9. **Page titles** do not tell pages apart: the event page and a date page share one title. Titles end in "Lidmaat", not in the organization's name.
10. **404 page** has no header or menu, and its link is announced as a button.
11. **Waiting list form:** the number field is only labelled with the ticket name, "Standaard".
12. **Empty basket:** "Naar afrekenen" is a link without a destination that a screen reader can still activate.
13. **The seat legend lists "geblokkeerd"** although buyers cannot do anything with it.

## Text and facts for the organization to decide

- The terms checkbox shows no link when no terms address is set, so the buyer agrees to something they cannot read.
- "Je plaatsen blijven voor jou vrijgehouden" and other promises about reserved places stay as they are.
