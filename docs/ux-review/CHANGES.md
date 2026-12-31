# Changes: a more readable and accessible ticket site (2026-12-28)

## In short

The layout, colors, fonts and logo stay as they were. The new directions in `options/` were not chosen. What changed:

- **Rounding and positions follow one rule.** Boxes 14 px, buttons 8 px, 16 px space inside boxes, one left edge, a right column of 320 px.
- **Ordering is easier to find.** The order button is near the top and the main buttons are 44 px high.
- **Blind buyers can choose their own seat** from a list per row, and hear which seat is a better choice.
- **Cancelled and sold-out dates look that way.**
- **Every page has its own title**, ending in the name of the organization.
- **Keyboard focus is clearly visible** on every button, also in the admin.

Checked with axe-core (all rules) on the pages below, on a computer (1280 px) and a phone (390 px), and with a full order using only the keyboard.

## Public pages

### Home

Dates say "tot en met". The title is now "Wat is er te doen? · organization". The language button shows the word "Taal". Layout unchanged.

| State | Before | After |
|---|---|---|
| home | [desktop](before/home-desktop.jpg) · [mobile](before/home-mobile.jpg) | [desktop](after/home-desktop.jpg) · [mobile](after/home-mobile.jpg) |
| home-language-menu | [desktop](before/home-language-menu-desktop.jpg) · [mobile](before/home-language-menu-mobile.jpg) | [desktop](after/home-language-menu-desktop.jpg) · [mobile](after/home-language-menu-mobile.jpg) |
| home-empty | [desktop](before/home-empty-desktop.jpg) · [mobile](before/home-empty-mobile.jpg) | – |

### Event page

Price and "Tickets bestellen" moved from the bottom of the column to right under the photo; button 44 px high. Dates and passes you can order are underlined. When every date is sold out the button becomes "Naar de wachtlijst" (or a "Uitverkocht" label without a waiting list). Photo rounding 8 to 14 px, shadows removed, 16 px inside every box.

| State | Before | After |
|---|---|---|
| event | [desktop](before/event-desktop.jpg) · [mobile](before/event-mobile.jpg) | [desktop](after/event-desktop.jpg) · [mobile](after/event-mobile.jpg) |
| event-numbered | [desktop](before/event-numbered-desktop.jpg) · [mobile](before/event-numbered-mobile.jpg) | [desktop](after/event-numbered-desktop.jpg) · [mobile](after/event-numbered-mobile.jpg) |
| event-sold-out | [desktop](before/event-sold-out-desktop.jpg) · [mobile](before/event-sold-out-mobile.jpg) | [desktop](after/event-sold-out-desktop.jpg) · [mobile](after/event-sold-out-mobile.jpg) |
| event-passes | [desktop](before/event-passes-desktop.jpg) · [mobile](before/event-passes-mobile.jpg) | [desktop](after/event-passes-desktop.jpg) · [mobile](after/event-passes-mobile.jpg) |
| event-timeslots | [desktop](before/event-timeslots-desktop.jpg) · [mobile](before/event-timeslots-mobile.jpg) | [desktop](after/event-timeslots-desktop.jpg) · [mobile](after/event-timeslots-mobile.jpg) |

### Calendar and time slots

Starts at the same left edge as the other pages. Screen readers hear full weekday names and no empty lists. The "Geannuleerd" label stays inside its cell on a phone. Time buttons are 44 px high. The time slot page has its own page title and the normal back link.

| State | Before | After |
|---|---|---|
| calendar | [desktop](before/calendar-desktop.jpg) · [mobile](before/calendar-mobile.jpg) | [desktop](after/calendar-desktop.jpg) · [mobile](after/calendar-mobile.jpg) |
| calendar-passes | [desktop](before/calendar-passes-desktop.jpg) · [mobile](before/calendar-passes-mobile.jpg) | [desktop](after/calendar-passes-desktop.jpg) · [mobile](after/calendar-passes-mobile.jpg) |
| calendar-days | [desktop](before/calendar-days-desktop.jpg) · [mobile](before/calendar-days-mobile.jpg) | [desktop](after/calendar-days-desktop.jpg) · [mobile](after/calendar-days-mobile.jpg) |
| calendar-timeslots | [desktop](before/calendar-timeslots-desktop.jpg) · [mobile](before/calendar-timeslots-mobile.jpg) | [desktop](after/calendar-timeslots-desktop.jpg) · [mobile](after/calendar-timeslots-mobile.jpg) |

### Choosing seats

"Kies uit een lijst" (hidden on screen since 2026-12-28; it appears with the Tab key and for screen readers, so the images still show it): the free seats per row, with a heading per row, price and number of free seats. After a poor choice the better seat is named in words. "geblokkeerd" is now "niet beschikbaar" for buyers. Plan rounding 8 to 14 px, zoom bar 10 px, right column 320 px.

| State | Before | After |
|---|---|---|
| seats-empty | [desktop](before/seats-empty-desktop.jpg) · [mobile](before/seats-empty-mobile.jpg) | [desktop](after/seats-empty-desktop.jpg) · [mobile](after/seats-empty-mobile.jpg) |
| seats-chosen | [desktop](before/seats-chosen-desktop.jpg) · [mobile](before/seats-chosen-mobile.jpg) | [desktop](after/seats-chosen-desktop.jpg) · [mobile](after/seats-chosen-mobile.jpg) |
| seats-taken-error | [desktop](before/seats-taken-error-desktop.jpg) | – |
| seats-finder | [desktop](before/seats-finder-desktop.jpg) · [mobile](before/seats-finder-mobile.jpg) | [desktop](after/seats-finder-desktop.jpg) · [mobile](after/seats-finder-mobile.jpg) |
| seats-list | – | [desktop](after/seats-list-desktop.jpg) · [mobile](after/seats-list-mobile.jpg) |
| seats-list-chosen | – | [desktop](after/seats-list-chosen-desktop.jpg) |

### Choosing tickets

The "Jouw plaatsen" box starts level with the ticket list. Plus and minus buttons are 44 px. The price list is as wide as the column above it.

| State | Before | After |
|---|---|---|
| places-empty | [desktop](before/places-empty-desktop.jpg) · [mobile](before/places-empty-mobile.jpg) | [desktop](after/places-empty-desktop.jpg) · [mobile](after/places-empty-mobile.jpg) |
| places-chosen | [desktop](before/places-chosen-desktop.jpg) · [mobile](before/places-chosen-mobile.jpg) | [desktop](after/places-chosen-desktop.jpg) · [mobile](after/places-chosen-mobile.jpg) |
| places-passes | [desktop](before/places-passes-desktop.jpg) · [mobile](before/places-passes-mobile.jpg) | [desktop](after/places-passes-desktop.jpg) · [mobile](after/places-passes-mobile.jpg) |

### Cancelled date

No longer shows free places, ticket counters or prices, only that nothing can be chosen.

| State | Before | After |
|---|---|---|
| performance-cancelled | [desktop](before/performance-cancelled-desktop.jpg) · [mobile](before/performance-cancelled-mobile.jpg) | [desktop](after/performance-cancelled-desktop.jpg) · [mobile](after/performance-cancelled-mobile.jpg) |

### Scanned tickets (added 2026-12-28, no images)

On the order page the QR code of a ticket is blurred as soon as it is scanned at the door, live, with "Gescand" below it. An eye button shows it again and hides it; screen readers hear the change. An extra that was handed out does the same, with "Al opgehaald"; its code used to disappear. A pass or a card for visits is blurred only when all its entries are used.

### Waiting list

The number field is labelled "Aantal Standaard" instead of "Standaard". Button 44 px high.

| State | Before | After |
|---|---|---|
| waiting-form | [desktop](before/waiting-form-desktop.jpg) · [mobile](before/waiting-form-mobile.jpg) | [desktop](after/waiting-form-desktop.jpg) · [mobile](after/waiting-form-mobile.jpg) |
| waiting-place | [desktop](before/waiting-place-desktop.jpg) · [mobile](before/waiting-place-mobile.jpg) | [desktop](after/waiting-place-desktop.jpg) · [mobile](after/waiting-place-mobile.jpg) |

### Checkout

Right column 320 px like the other pages, main button 44 px. While the basket is empty, "Naar afrekenen" can no longer be followed.

| State | Before | After |
|---|---|---|
| checkout | [desktop](before/checkout-desktop.jpg) · [mobile](before/checkout-mobile.jpg) | [desktop](after/checkout-desktop.jpg) · [mobile](after/checkout-mobile.jpg) |
| checkout-empty | [desktop](before/checkout-empty-desktop.jpg) · [mobile](before/checkout-empty-mobile.jpg) | [desktop](after/checkout-empty-desktop.jpg) · [mobile](after/checkout-empty-mobile.jpg) |
| checkout-errors | [desktop](before/checkout-errors-desktop.jpg) · [mobile](before/checkout-errors-mobile.jpg) | [desktop](after/checkout-errors-desktop.jpg) · [mobile](after/checkout-errors-mobile.jpg) |
| checkout-other-event | [desktop](before/checkout-other-event-desktop.jpg) · [mobile](before/checkout-other-event-mobile.jpg) | [desktop](after/checkout-other-event-desktop.jpg) · [mobile](after/checkout-other-event-mobile.jpg) |
| checkout-load-error | [desktop](before/checkout-load-error-desktop.jpg) · [mobile](before/checkout-load-error-mobile.jpg) | [desktop](after/checkout-load-error-desktop.jpg) · [mobile](after/checkout-load-error-mobile.jpg) |

### Order page

Total inside the box, download button next to "Tickets", a "Naar je tickets" link at the top, a heading "Ticket 1 van 6" per ticket, and a different description for every QR code.

| State | Before | After |
|---|---|---|
| order-confirmed | [desktop](before/order-confirmed-desktop.jpg) · [mobile](before/order-confirmed-mobile.jpg) | [desktop](after/order-confirmed-desktop.jpg) · [mobile](after/order-confirmed-mobile.jpg) |
| order-seats | [desktop](before/order-seats-desktop.jpg) · [mobile](before/order-seats-mobile.jpg) | [desktop](after/order-seats-desktop.jpg) · [mobile](after/order-seats-mobile.jpg) |
| order-pending | [desktop](before/order-pending-desktop.jpg) · [mobile](before/order-pending-mobile.jpg) | [desktop](after/order-pending-desktop.jpg) · [mobile](after/order-pending-mobile.jpg) |
| order-expired | [desktop](before/order-expired-desktop.jpg) · [mobile](before/order-expired-mobile.jpg) | – |
| order-cancelled | [desktop](before/order-cancelled-desktop.jpg) · [mobile](before/order-cancelled-mobile.jpg) | [desktop](after/order-cancelled-desktop.jpg) · [mobile](after/order-cancelled-mobile.jpg) |
| order-pay-qr | [desktop](before/order-pay-qr-desktop.jpg) · [mobile](before/order-pay-qr-mobile.jpg) | – |

### Subscriptions

Same seat list, column width and spacing as the event pages.

| State | Before | After |
|---|---|---|
| subscription | [desktop](before/subscription-desktop.jpg) · [mobile](before/subscription-mobile.jpg) | [desktop](after/subscription-desktop.jpg) · [mobile](after/subscription-mobile.jpg) |
| subscription-not-started | [desktop](before/subscription-not-started-desktop.jpg) · [mobile](before/subscription-not-started-mobile.jpg) | [desktop](after/subscription-not-started-desktop.jpg) · [mobile](after/subscription-not-started-mobile.jpg) |
| subscription-checkout-empty | [desktop](before/subscription-checkout-empty-desktop.jpg) · [mobile](before/subscription-checkout-empty-mobile.jpg) | [desktop](after/subscription-checkout-empty-desktop.jpg) · [mobile](after/subscription-checkout-empty-mobile.jpg) |
| renewal | [desktop](before/renewal-desktop.jpg) · [mobile](before/renewal-mobile.jpg) | [desktop](after/renewal-desktop.jpg) · [mobile](after/renewal-mobile.jpg) |

### 404 and error page

The 404 page now has the header, footer and language choice, and its button is a real link. The error page has a page title and no longer sends buyers to the server log.

| State | Before | After |
|---|---|---|
| 404 | [desktop](before/404-desktop.jpg) · [mobile](before/404-mobile.jpg) | [desktop](after/404-desktop.jpg) · [mobile](after/404-mobile.jpg) |
| error-page | [desktop](before/error-page-desktop.jpg) · [mobile](before/error-page-mobile.jpg) | [desktop](after/error-page-desktop.jpg) · [mobile](after/error-page-mobile.jpg) |

## Other pages (one round)

Login, forgot password, reset password, invite and setup now have a main heading. All admin pages get the visible keyboard focus. Admin seating plans get the new rounding of the plan and zoom bar. Nothing else was changed there.

| Page | Before | After |
|---|---|---|
| account | [desktop](before/account-desktop.jpg) · [mobile](before/account-mobile.jpg) | [desktop](after/account-desktop.jpg) · [mobile](after/account-mobile.jpg) |
| dashboard | [desktop](before/dashboard-desktop.jpg) · [mobile](before/dashboard-mobile.jpg) | [desktop](after/dashboard-desktop.jpg) · [mobile](after/dashboard-mobile.jpg) |
| dashboard-404 | [desktop](before/dashboard-404-desktop.jpg) · [mobile](before/dashboard-404-mobile.jpg) | [desktop](after/dashboard-404-desktop.jpg) · [mobile](after/dashboard-404-mobile.jpg) |
| date-guests | [desktop](before/date-guests-desktop.jpg) · [mobile](before/date-guests-mobile.jpg) | [desktop](after/date-guests-desktop.jpg) · [mobile](after/date-guests-mobile.jpg) |
| date-hall | [desktop](before/date-hall-desktop.jpg) · [mobile](before/date-hall-mobile.jpg) | [desktop](after/date-hall-desktop.jpg) · [mobile](after/date-hall-mobile.jpg) |
| date-seats | [desktop](before/date-seats-desktop.jpg) · [mobile](before/date-seats-mobile.jpg) | [desktop](after/date-seats-desktop.jpg) · [mobile](after/date-seats-mobile.jpg) |
| date-sell | [desktop](before/date-sell-desktop.jpg) · [mobile](before/date-sell-mobile.jpg) | [desktop](after/date-sell-desktop.jpg) · [mobile](after/date-sell-mobile.jpg) |
| discount | [desktop](before/discount-desktop.jpg) · [mobile](before/discount-mobile.jpg) | [desktop](after/discount-desktop.jpg) · [mobile](after/discount-mobile.jpg) |
| discount-new | [desktop](before/discount-new-desktop.jpg) · [mobile](before/discount-new-mobile.jpg) | [desktop](after/discount-new-desktop.jpg) · [mobile](after/discount-new-mobile.jpg) |
| discounts | [desktop](before/discounts-desktop.jpg) · [mobile](before/discounts-mobile.jpg) | [desktop](after/discounts-desktop.jpg) · [mobile](after/discounts-mobile.jpg) |
| event-extras | [desktop](before/event-extras-desktop.jpg) · [mobile](before/event-extras-mobile.jpg) | [desktop](after/event-extras-desktop.jpg) · [mobile](after/event-extras-mobile.jpg) |
| event-name-card | [desktop](before/event-name-card-desktop.jpg) · [mobile](before/event-name-card-mobile.jpg) | [desktop](after/event-name-card-desktop.jpg) · [mobile](after/event-name-card-mobile.jpg) |
| event-orders | [desktop](before/event-orders-desktop.jpg) · [mobile](before/event-orders-mobile.jpg) | [desktop](after/event-orders-desktop.jpg) · [mobile](after/event-orders-mobile.jpg) |
| event-overview | [desktop](before/event-overview-desktop.jpg) · [mobile](before/event-overview-mobile.jpg) | [desktop](after/event-overview-desktop.jpg) · [mobile](after/event-overview-mobile.jpg) |
| event-settings | [desktop](before/event-settings-desktop.jpg) · [mobile](before/event-settings-mobile.jpg) | [desktop](after/event-settings-desktop.jpg) · [mobile](after/event-settings-mobile.jpg) |
| event-waiting | [desktop](before/event-waiting-desktop.jpg) · [mobile](before/event-waiting-mobile.jpg) | [desktop](after/event-waiting-desktop.jpg) · [mobile](after/event-waiting-mobile.jpg) |
| events | [desktop](before/events-desktop.jpg) · [mobile](before/events-mobile.jpg) | [desktop](after/events-desktop.jpg) · [mobile](after/events-mobile.jpg) |
| events-new-dialog | [desktop](before/events-new-dialog-desktop.jpg) · [mobile](before/events-new-dialog-mobile.jpg) | [desktop](after/events-new-dialog-desktop.jpg) · [mobile](after/events-new-dialog-mobile.jpg) |
| forgot-password | [desktop](before/forgot-password-desktop.jpg) · [mobile](before/forgot-password-mobile.jpg) | [desktop](after/forgot-password-desktop.jpg) · [mobile](after/forgot-password-mobile.jpg) |
| invite | [desktop](before/invite-desktop.jpg) · [mobile](before/invite-mobile.jpg) | [desktop](after/invite-desktop.jpg) · [mobile](after/invite-mobile.jpg) |
| kassa | [desktop](before/kassa-desktop.jpg) · [mobile](before/kassa-mobile.jpg) | [desktop](after/kassa-desktop.jpg) · [mobile](after/kassa-mobile.jpg) |
| login | [desktop](before/login-desktop.jpg) · [mobile](before/login-mobile.jpg) | [desktop](after/login-desktop.jpg) · [mobile](after/login-mobile.jpg) |
| login-error | [desktop](before/login-error-desktop.jpg) · [mobile](before/login-error-mobile.jpg) | [desktop](after/login-error-desktop.jpg) · [mobile](after/login-error-mobile.jpg) |
| order-detail | [desktop](before/order-detail-desktop.jpg) · [mobile](before/order-detail-mobile.jpg) | [desktop](after/order-detail-desktop.jpg) · [mobile](after/order-detail-mobile.jpg) |
| orders | [desktop](before/orders-desktop.jpg) · [mobile](before/orders-mobile.jpg) | [desktop](after/orders-desktop.jpg) · [mobile](after/orders-mobile.jpg) |
| reset-password | [desktop](before/reset-password-desktop.jpg) · [mobile](before/reset-password-mobile.jpg) | [desktop](after/reset-password-desktop.jpg) · [mobile](after/reset-password-mobile.jpg) |
| scan | [desktop](before/scan-desktop.jpg) · [mobile](before/scan-mobile.jpg) | [desktop](after/scan-desktop.jpg) · [mobile](after/scan-mobile.jpg) |
| seating-editor | [desktop](before/seating-editor-desktop.jpg) · [mobile](before/seating-editor-mobile.jpg) | [desktop](after/seating-editor-desktop.jpg) · [mobile](after/seating-editor-mobile.jpg) |
| seating-plan | [desktop](before/seating-plan-desktop.jpg) · [mobile](before/seating-plan-mobile.jpg) | [desktop](after/seating-plan-desktop.jpg) · [mobile](after/seating-plan-mobile.jpg) |
| settings | [desktop](before/settings-desktop.jpg) · [mobile](before/settings-mobile.jpg) | [desktop](after/settings-desktop.jpg) · [mobile](after/settings-mobile.jpg) |
| settings-accounts | [desktop](before/settings-accounts-desktop.jpg) · [mobile](before/settings-accounts-mobile.jpg) | [desktop](after/settings-accounts-desktop.jpg) · [mobile](after/settings-accounts-mobile.jpg) |
| settings-audit | [desktop](before/settings-audit-desktop.jpg) · [mobile](before/settings-audit-mobile.jpg) | [desktop](after/settings-audit-desktop.jpg) · [mobile](after/settings-audit-mobile.jpg) |
| settings-payments | [desktop](before/settings-payments-desktop.jpg) · [mobile](before/settings-payments-mobile.jpg) | [desktop](after/settings-payments-desktop.jpg) · [mobile](after/settings-payments-mobile.jpg) |
| settings-roles | [desktop](before/settings-roles-desktop.jpg) · [mobile](before/settings-roles-mobile.jpg) | [desktop](after/settings-roles-desktop.jpg) · [mobile](after/settings-roles-mobile.jpg) |
| settings-seasons | [desktop](before/settings-seasons-desktop.jpg) · [mobile](before/settings-seasons-mobile.jpg) | [desktop](after/settings-seasons-desktop.jpg) · [mobile](after/settings-seasons-mobile.jpg) |
| setup | [desktop](before/setup-desktop.jpg) · [mobile](before/setup-mobile.jpg) | [desktop](after/setup-desktop.jpg) · [mobile](after/setup-mobile.jpg) |
| subscription-detail | [desktop](before/subscription-detail-desktop.jpg) · [mobile](before/subscription-detail-mobile.jpg) | [desktop](after/subscription-detail-desktop.jpg) · [mobile](after/subscription-detail-mobile.jpg) |
| subscription-new | [desktop](before/subscription-new-desktop.jpg) · [mobile](before/subscription-new-mobile.jpg) | [desktop](after/subscription-new-desktop.jpg) · [mobile](after/subscription-new-mobile.jpg) |
| subscription-sell | [desktop](before/subscription-sell-desktop.jpg) · [mobile](before/subscription-sell-mobile.jpg) | [desktop](after/subscription-sell-desktop.jpg) · [mobile](after/subscription-sell-mobile.jpg) |
| subscriptions | [desktop](before/subscriptions-desktop.jpg) · [mobile](before/subscriptions-mobile.jpg) | [desktop](after/subscriptions-desktop.jpg) · [mobile](after/subscriptions-mobile.jpg) |
| venue | [desktop](before/venue-desktop.jpg) · [mobile](before/venue-mobile.jpg) | [desktop](after/venue-desktop.jpg) · [mobile](after/venue-mobile.jpg) |
| venues | [desktop](before/venues-desktop.jpg) · [mobile](before/venues-mobile.jpg) | [desktop](after/venues-desktop.jpg) · [mobile](after/venues-mobile.jpg) |

## Text changes

| Where | Old | New |
|---|---|---|
| Dates | {from} t.e.m. {to} | {from} tot en met {to} |
| Seat advice | De gestippelde plaatsen zijn een betere keuze voor jullie groep. | Een betere keuze in de buurt: Rij G, stoel 7. Op het plan zijn betere plaatsen gestippeld. |
| Empty basket, seats | Klik op een vrije plaats om ze voor je vast te houden. | Kies een vrije plaats op het plan. We houden ze een tijdje voor je vast. |
| Empty basket, subscription | Klik op een vrije plaats. Ze wordt op alle datums tegelijk voor je vastgehouden. | Kies een vrije plaats op het plan. We houden ze op alle datums tegelijk voor je vast. |
| No seats side by side | … of klik zelf op het plan. | … of kies zelf plaatsen. |
| Waiting for payment | In afwachting van betaling. | We wachten op je betaling. |
| Flex pass, full date | volzet | uitverkocht |
| Seat state for buyers | geblokkeerd | niet beschikbaar |
| QR code | QR-code van het ticket | QR-code van ticket 1 van 6 |
| Error page | … lukt het niet, kijk dan in de serverlog. | … Lukt het niet, neem dan contact op met de organisatie. |
| Error page | Referentie voor de serverlog | Referentie voor de organisatie |

The English texts changed in the same way. Facts, prices and legal text were not changed.

## Check rounds

1. Public pages, round 1: found a crowded sold-out box, a badge that broke over three lines, "Lidmaat" in the 404 title, seat advice that ignored the seats already chosen, and tickets far down on long orders. All fixed.
2. Public pages, round 2: no new problems. Seven pages were also checked in English at 320 px wide: no violations, no sideways scrolling.
3. Other pages, one round: the reset password page still had no main heading. Fixed and checked again.

## Still open

- **Terms checkbox:** without a terms address, buyers accept terms they cannot open. Kept on purpose until the organization decides the legal side.
- The open language menu lies outside a page landmark. This is an axe best-practice hint, not a WCAG failure, and comes from the menu component.
- In the seat list every seat is one Tab stop. Screen reader users jump by heading; with only a keyboard the plan with arrow keys is faster.
- On a sold-out date the grayed-out ticket counters stay below the waiting list, because places can come back while the page is open.
- The order page still lists the order before the tickets. The new link at the top jumps past it.

## Not checked

- `global-error`, checkout after the time ran out, a failed payment, a waiting list offer, an order with extras or names to change: hard to reach with the test data. Loading states were not captured.
- Login with a two-step code, a valid reset link, the running scanner (needs a camera), most admin dialogs, a real payment provider, the developer page `/test`.
- No new screenshot: home without events, the taken-seat message, the test payment screen (used in the keyboard order), and a pending or expired order as separate states.
- No real screen reader was used, and speed was not measured.

## Test script for a person (NVDA or VoiceOver)

NVDA: Chrome or Firefox on Windows. VoiceOver: Safari on a Mac (Cmd+F5). About 15 minutes. Do not look at the screen.

1. **Home.** Load the page. Do you hear a title with "Wat is er te doen?" and the organization? Press Tab: is "Naar de inhoud" first? Press Enter.
2. **Find a show.** Jump by heading (NVDA: H, VoiceOver: Ctrl+Option+Cmd+H). Can you tell the shows apart? Open one with numbered seats.
3. **Event page.** Find the price, the dates and "Tickets bestellen". Is a cancelled or sold-out date clear?
4. **Calendar.** Move through the table. Do you hear the full weekday and date?
5. **Seats.** Press "Kies uit een lijst". Jump by heading to a row and choose a seat. Do you hear that it was added, and the total?
6. **Bad choice.** Choose a seat that leaves one seat alone. Do you hear which seat is better?
7. **Plan.** Press "Toon het zaalplan". Use the arrow keys and Enter to choose a seat.
8. **Checkout.** Fill in two different e-mail addresses and submit. Do you hear the error, and are you in the right field? Correct it and finish.
9. **Order page.** Find "Ticket 1", its QR code and the PDF download.
10. **Wrong address.** Open an address that does not exist. Can you get back to the start?

Write down for each step: done or not, what was unclear, and what you heard twice.
