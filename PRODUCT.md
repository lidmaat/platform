# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Occasional buyer (first priority on public pages).** Parent, grandparent or friend of a member. Often on a phone, often once a year, not technical. Job: find the right show, choose a date and places, pay, and have the tickets ready at the door. When interests conflict on a public page, this buyer wins.
- **Returning member.** Buys subscriptions or passes, renews fixed seats through a link in a mail.
- **Staff and volunteers.** Manage events, venues and orders in the dashboard, sell at the box office and scan tickets at the door.

## Product Purpose

Open-source, self-hostable ticketing for non-profits such as theatre schools, swimming clubs and youth groups. Free and paid tickets, seating plans with live seat choice, online payment, PDF tickets and scanning at the door.

## Positioning

One instance per organization with its own database, AGPL-3.0, and fixed pricing for the hosted version: never a fee per ticket.

## Operating Context

- Public route: front page, event, calendar (skipped when one date is left), performance with seating plan or ticket counters, checkout, order page with tickets.
- Places are held in a basket for a limited time. The server decides seats, stock and prices.
- Buyers return to their order through a secret link in the confirmation mail. They have no account.

## Capabilities and Constraints

- Dutch and English, chosen by the visitor, without a language in the URL. Organizations write their own texts in each language.
- Status on 2026-12-28: early development, not ready for real sales.
- Real payments, PDFs and mails still have to be tested end to end.
- Dark mode is not designed.

## Brand Commitments

- Name and logo: Lidmaat (`docs/brand/`).
- Default brand color is petrol `#0e5a66`, with amber `#d08a2c` as accent and a cream page background.
- Public pages take the organization's own brand color and logo. Every design must work with any color an organization may choose.
- Voice: Flemish Dutch, informal "je". Write out abbreviations that a screen reader reads badly, such as "t.e.m.".

## Evidence on Hand

- Demo data through `pnpm db:seed`. There are no real customers, quotes or usage figures in this repository. Do not invent them.

## Product Principles

1. A first-time buyer always knows where they are, what is chosen and what comes next.
2. Plain words before clever words.
3. The person who cannot see the seating plan gets the same choice of seats as the person who can.
4. The organization is the host. Lidmaat stays in the background.

## Accessibility & Inclusion

Target WCAG 2.2 AA. Public pages must be fully usable with a screen reader and with only a keyboard.
