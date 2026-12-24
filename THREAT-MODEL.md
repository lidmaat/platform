# Threat model: Lidmaat platform
<!-- threat-model-format: 1 -->

> Draft written from the code and the design documents. Not yet read by an owner. Statements marked
> `(assumed)` are not established by the repository or the docs.

## System
Lidmaat is an open-source (AGPL-3.0), self-hostable ticketing web app for non-profits: seat maps with live seat
choice, free and paid tickets (Stripe), PDF tickets by mail, QR scanning at the door, a staff dashboard. It runs as a
Next.js app with a Hono API under `/api/v1`, a pg-boss background worker, and PostgreSQL (`compose.prod.yaml`).
Single-tenant: one instance = one organization = one database; one web process per database, enforced at startup
(`src/server/web-singleton.ts`). The app serves plain HTTP and is always behind a reverse proxy that sets
`X-Forwarded-For` (Caddy in `compose.prod.yaml`; `TRUSTED_PROXIES`). It is internet-facing. The organization runs it
self-hosted, or Lidmaat hosts it on `*.lidmaat.app` with the same image (docs 02 §2.13, §2.17).
Not shipped: `test/`, `e2e/`, `scripts/` (load tests, build helpers), `**/*.test.ts`, `**/*.int.test.ts`, `reviews/`.
`src/app/test` ships but answers 404 in production. Status: early development, not yet used for real sales (README).

## Principals
- P1 Anonymous visitor / buyer: anyone on the internet. Buyers never get an account (docs 02 §2.6). Controls: public
  pages and API (`/cart*`, `/checkout`, seat state, realtime room names), the basket cookie, all request headers,
  `X-Request-Id`, the client address behind the proxy. Trusted for: nothing.
- P2 Order-link holder: whoever has an order's 43-character secret (`/t/<token>`, sent by mail). Controls: the token in
  paths and room names. Trusted for: viewing that order, paying it, downloading its ticket PDF.
- P3 Invitee: whoever has a staff invite link. Controls: the invite token, the password and name chosen on accepting.
  Trusted for: creating one staff account with the invited role.
- P4 Payment provider: Stripe (Bancontact Pay is built but not in use, docs 02 §2.10.1). Controls: webhook request
  bodies and headers on `/api/v1/webhooks/:provider`, and the answers to status queries. Trusted for: the status and
  amount of a payment, only after signature check and a fresh status query.
- P5 Staff member: signed-in account with a role (`scanner`, `box_office`, `board`, or a role the organization made).
  Controls: every staff API body, uploads, scans. Trusted for: exactly the permissions of their role
  (`src/core/security/permissions.ts`).
- P6 Administrator / owner: staff with `settings.manage`, `staff.manage`, `roles.manage`. Controls: organization
  settings, payment provider keys, SMTP server, roles, invites, event content. Trusted for: running the organization;
  not for taking over from the owner or removing the last admin.
- P7 Setup-code holder: before the instance is set up, whoever has `SETUP_TOKEN` or the one-time code from the server
  log. Controls: organization name, first admin, payment and mail settings. Trusted for: setting up once.
- P8 Hosted dashboard: Lidmaat's own control panel, only on hosted instances with `DASHBOARD_PUBLIC_KEY` set. Controls:
  signed SSO and usage tokens. Trusted for: identifying an existing staff member (never a role), reading usage counts.
- P9 Operator: whoever runs the containers. Controls: `.env`, compose, proxy, backups, database. Trusted for:
  everything.

## Assets
- A1 Payments: an order confirmed without the matching payment gives free tickets; leaked provider keys give access to
  the organization's payment account.
- A2 Seats and stock: a seat sold twice, or a hall held empty by scripted baskets, during a sale.
- A3 Personal data: buyer names, e-mail and postal addresses, attendee names, staff accounts, IP addresses in the audit
  log (GDPR).
- A4 Staff accounts and roles: control over the organization, its exports, refunds and settings.
- A5 Ticket validity: a forged or reused ticket admitted at the door.
- A6 `BETTER_AUTH_SECRET` and what is derived from it: sessions, sealed secrets (payment keys, SMTP password, queued
  mail links), the ticket signing key.
- A7 Mail reputation: the instance sends mail from the organization's server.
- A8 Availability during a sale (one web process).

## Wanted
- W1 An order is confirmed, or marked paid, without a genuine payment of the right amount: forged or replayed
  webhook, the test provider reachable in production, a refresh path that trusts the client. Where: S2, S1.
  Why: money and tickets are the product (assumed priority).
- W2 A seat is sold twice, a price or limit is decided by client input, or one network holds a hall. Where: S1, S4.
  Why: docs 02 §0.3 "the database is the truth" for seats, stock and payments.
- W3 A visitor or order-link holder reads another buyer's order, tickets or personal data (token guessing, token in
  logs, realtime order room, ticket PDF). Where: S1, S7, S9. Why: A3 (assumed priority).
- W4 A staff member does more than their role allows: a route or page without the permission check, granting a role
  or permission they do not hold, removing the last admin. Where: S4, S3. Why: A4 (assumed priority).
- W5 Staff account takeover: password reset, invite, SSO, session or CSRF flaws. Where: S3, S4. Why: A4 (assumed).
- W6 A forged, altered or already-used ticket scans as `ok`. Where: S5. Why: A5 (assumed priority).
- W7 Taking over an instance before or after setup, or reading `/usage` without a dashboard token. Where: S6.
  Why: A4 (assumed priority).
- W8 Script running on the public pages from organization- or buyer-entered content (rich text, uploads, names).
  Where: S4, S8. Why: public pages carry the checkout (assumed priority).

## Not wanted
- N1 Sessions, sealed secrets and ticket QR signatures all derive from `BETTER_AUTH_SECRET`; no separate ticket
  signing secret. Reason: accepted risk, revisit when such a rotation is needed. Source: docs 08-voortgang
  "Apart geheim voor tickets" (2026-12-07).
- N2 Two-factor authentication is strongly recommended for powerful roles, not enforced. Reason: owner decision.
  Source: docs 02 §2.6, docs 08-voortgang SA-04 (relaxed 2026-12-02).
- N3 Rate limits, the network hold tracker and the live-update hub live in process memory and are not shared between
  processes. Reason: one web process per database by design, a second refuses to start. Source: README "Self-hosting",
  docs 02 §2.13.
- N4 The esbuild dev-server advisory reached through drizzle-kit. Reason: not reachable in Lidmaat. Source: docs
  08-voortgang (`pnpm audit --prod`).

## Validation
- V1 A finding names the request, the principal (P1–P9) that sends it, and the handler path from the route in
  `src/api/routes/` or `src/app/` to the sink (assumed).
- V2 A denial of service counts when a principal below P5 causes it without a session; one that needs staff
  or the operator is not acted on (assumed).
- V3 Proof in this repository: integration tests run against PostgreSQL (`*.int.test.ts`, helpers in `test/`, e.g.
  `src/api/route-guards.int.test.ts`, `src/api/rate-limit.int.test.ts`, `src/api/routes/payments.int.test.ts`);
  the full gate is `pnpm check` (CLAUDE.md).
- V4 A payment finding shows the provider event or status answer and why `applyState` confirms on it.

## Surfaces
### S1 Public buying: basket, checkout, order link, ticket PDF
- paths: `src/api/routes/cart.ts`, `src/api/routes/checkout.ts`, `src/api/routes/public.ts`, `src/api/routes/tickets.ts`, `src/api/routes/payments.ts`, `src/modules/orders/**`, `src/modules/events/**`, `src/app/(public)/**`
- reached by: P1, P2
- input: seat keys, places, ticket type choices, buyer details, expected total, basket cookie, order token in the path
- invariants:
  - I1 Seats are taken under a row lock in one transaction; a valid seat has at most one ticket. Enforced:
    `src/modules/orders/holds.ts` `holdSeats`; `src/db/schema/order.ts` index `ticket_seat_valid_unique`.
  - I2 Prices and totals are computed on the server from the ticket types; a client total is only compared, never
    charged. Enforced: `src/modules/orders/checkout.ts` `checkout` (`price_changed`).
  - I3 Order and basket tokens are 32 random bytes, stored only as sha256, and matched by hash. Enforced:
    `src/modules/orders/shared.ts` `newToken` `hashToken`; `src/modules/orders/holds.ts` `openCart`.
  - I4 Token routes check the format before any lookup and are rate-limited per client network. Enforced:
    `src/core/orders.ts` `TOKEN_PATTERN`; `src/api/middleware.ts` `PUBLIC_LIMITS` `limitPerIp`.
  - I5 One network cannot hold more than a fixed number of tickets over its baskets. Enforced:
    `src/api/middleware.ts` `networkHolds` `NETWORK_HOLDS`.
- sinks: seat and order rows, payment start at the provider, PDF rendering, confirmation mail

### S2 Payment provider callbacks and payment state
- paths: `src/api/routes/payments.ts`, `src/api/routes/payment-providers.ts`, `src/modules/payments/**`
- reached by: P4, P1 (anyone can POST to the webhook path), P2 (refresh)
- input: webhook body and signature header, provider status answers, provider name in the path
- invariants:
  - I6 A callback is refused unless the provider module verifies its signature over the raw body. Enforced:
    `src/modules/payments/providers/stripe.ts` `stripeProvider.handleCallback` (`webhooks.constructEvent`);
    `src/modules/payments/providers/bancontact-pay.ts` `verifyCallback`.
  - I7 A callback is kept once and its content is not trusted: the status is asked from the provider again.
    Enforced: `src/modules/payments/payments.ts` `handleProviderEvent`; `src/db/schema/payment.ts` `webhook_event_unique`.
  - I8 An order is confirmed only when the charged amount and currency match the payment and the seats are still
    held, under a lock on the order. Enforced: `src/modules/payments/payments.ts` `applyState`.
  - I9 The test provider and its "bank" screen exist only with `TEST_PAYMENTS`, which production refuses. Enforced:
    `src/modules/payments/registry.ts` `providerById`; `src/env.ts` schema `superRefine`;
    `src/modules/payments/test-bank.ts` `simulateTestOutcome`.
- sinks: order confirmation (tickets issued), refund alerts, provider API calls with sealed keys

### S3 Staff sign-in, invites, single sign-on, roles
- paths: `src/app/api/auth/**`, `src/modules/auth/**`, `src/modules/staff/**`, `src/api/routes/staff.ts`, `src/api/routes/roles.ts`, `src/app/dashboard/auth/**`
- reached by: P1, P3, P5, P6, P8
- input: e-mail and password, reset and invite tokens, SSO token, role and permission lists
- invariants:
  - I10 Nobody signs up; accounts are made only from invites or setup. Reset tokens are stored hashed and sessions end
    on reset. Enforced: `src/modules/auth/index.ts` `createAuth` (`disableSignUp`, `storeIdentifier: "hashed"`,
    `revokeSessionsOnPasswordReset`).
  - I11 Invite tokens are random and stored as sha256; accepting checks expiry, revocation and the invited address.
    Enforced: `src/modules/staff/invites.ts` `hashToken` `usable`.
  - I12 A staff member can only grant, invite to, or edit a role whose permissions they all hold; nobody changes
    their own role; the owner and the last admin are protected. Enforced: `src/core/security/permissions.ts`
    `canGrant`; `src/modules/staff/index.ts` `ensureAnotherAdmin`; `src/modules/staff/roles.ts`.
  - I13 An SSO token is Ed25519-signed, short-lived, used once, and never gives a role. Enforced:
    `src/modules/auth/sso-token.ts` `verifySsoToken`; `src/modules/auth/sso.ts` `consumeSsoToken`.
- sinks: sessions, role assignments, security and reset mails

### S4 Staff API and dashboard
- paths: `src/api/app.ts`, `src/api/kit.ts`, `src/api/middleware.ts`, `src/api/routes/*.ts`, `src/app/dashboard/**`, `src/modules/venues/**`, `src/modules/seasons/**`, `src/modules/organization/**`, `src/modules/mail/**`, `src/modules/audit/**`, `src/core/**`
- reached by: P5, P6
- input: JSON bodies (seating layouts up to 2 MB), uploads, rich text, CSV export requests, SMTP and payment settings
- invariants:
  - I14 Every route made with `defineRoute` requires a staff session, plus its `perm`, unless it says `auth: "public"`
    or `"user"`. Enforced: `src/api/kit.ts` `defineRoute`; `src/api/middleware.ts` `requireStaff`.
  - I15 Every dashboard page outside `/dashboard/auth` checks the session and permission on the server. Enforced:
    `src/modules/auth/session.ts` `requireStaffPage`; `src/proxy.ts` `needsLogin` (redirect only).
  - I16 A state-changing request with a session or basket cookie must come from a trusted origin. Enforced:
    `src/api/middleware.ts` `requireSameOrigin`; Better Auth `disableOriginCheck: false` in `src/modules/auth/index.ts`.
    The dashboard's origin (P8) is trusted only for `POST /api/auth/sso/consume` (`trustedOriginsFor`), never for `/api/v1`.
  - I17 Bodies are capped (100 KB JSON); larger uploads and layouts are read only after the staff check. Enforced:
    `src/api/app.ts` `createApi` (`staffOnly`), `src/api/middleware.ts` `limitBody`.
  - I18 Rich text is reduced to a whitelist (links http/https/mailto only, images only by file id) before it is stored;
    CSV cells that start like a formula are quoted. Enforced: `src/core/rich-text.ts` `sanitizeRichText` `safeHref`;
    `src/core/csv.ts` `csvCell`.
- sinks: database writes, refunds, exports of personal data, outgoing SMTP connections, rendered public pages

### S5 Scanner
- paths: `src/api/routes/scan.ts`, `src/modules/orders/scan.ts`, `src/modules/orders/ticket-code.ts`, `src/app/dashboard/(app)/tickets/scan/**`
- reached by: P5 (permission `tickets.scan`), P1 indirectly (the QR content is on tickets they hold)
- input: QR text, typed code, performance id, device time
- invariants:
  - I19 Scan routes need `tickets.scan`; scans are rate-limited per staff member. Enforced: `src/api/routes/scan.ts`
    `scanRoute` (`perm`, `limitPerStaff("scan")`).
  - I20 A QR is accepted only with a valid Ed25519 signature over `v1.<code>` under the current or a previous secret.
    Enforced: `src/modules/orders/ticket-code.ts` `codeFromQr`.
  - I21 Only one scan of a ticket returns `ok`: the ticket row is locked and the first check-in set conditionally.
    Enforced: `src/modules/orders/scan.ts` `scanQr`.
- sinks: `check_in` rows, `ticket.first_checked_in_at`, attendee names shown at the door

### S6 Setup, health and usage
- paths: `src/api/routes/setup.ts`, `src/api/routes/usage.ts`, `src/modules/setup/**`, `src/modules/usage/**`, `src/app/setup/**`
- reached by: P1, P7, P8
- input: setup code (body or Bearer), organization and admin details, SMTP test target, usage token
- invariants:
  - I22 Setup and its mail test are refused once the instance is set up, need the setup code (constant-time compare)
    and are limited per network; only one organization row can ever be inserted. Enforced: `src/api/routes/setup.ts`
    `requireSetupCode`; `src/modules/setup/index.ts` `checkSetupCode` `completeSetup`.
  - I23 `/usage` answers 404 unless a valid dashboard-signed token is sent and a dashboard key is configured.
    Enforced: `src/modules/usage/index.ts` `dashboardMayReadUsage`.
- sinks: first admin account, sealed payment keys, outgoing SMTP connection

### S7 Live updates
- paths: `src/api/routes/realtime.ts`, `src/modules/realtime/**`, `src/core/security/realtime-rooms.ts`
- reached by: P1, P2, P5
- input: `room` query parameter, session cookie
- invariants:
  - I24 A room is resolved on the server: `order:<token>` by token hash, admin rooms only with their permission,
    and the stream closes when access is lost. Enforced: `src/modules/realtime/rooms.ts` `resolveRoom`;
    `src/core/security/realtime-rooms.ts` `parseRoom` `adminRoomRefusal`.
  - I25 Open streams are capped per client network and per process. Enforced: `src/api/routes/realtime.ts`
    `STREAM_LIMITS`.
- sinks: event stream of seat and order changes

### S8 Uploaded files and media
- paths: `src/app/media/**`, `src/modules/files/**`, `src/core/files.ts`, `src/api/routes/settings.ts`
- reached by: P1 (reading), P5/P6 (uploading)
- input: image bytes and file name, crop area, media key and file name in the URL
- invariants:
  - I26 Uploads need the permission of their purpose; the format is detected from the bytes, pixel count is capped,
    and SVG is rasterized, never served as SVG. Enforced: `src/core/files.ts` `UPLOAD_PERMISSION`
    `isAcceptedFormat`; `src/modules/files/images.ts` `processImage`.
  - I27 Media paths are built only from a 22-character random key and an integer width of a known public file.
    Enforced: `src/core/files.ts` `parseVariant` `variantPath`; `src/modules/files/index.ts` `findPublicFile`.
- sinks: image decoder (sharp), file storage paths

### S9 Deployment, configuration and release
- paths: `Dockerfile`, `compose.prod.yaml`, `Caddyfile`, `docker/**`, `.github/workflows/*.yml`, `src/env.ts`, `src/server/**`, `src/proxy.ts`, `src/instrumentation.ts`
- reached by: P9; P1 through the proxy headers
- input: environment variables, `X-Forwarded-For`, workflow triggers
- invariants:
  - I28 Production refuses `TEST_PAYMENTS`, a non-https `APP_URL` and a placeholder or low-entropy
    `BETTER_AUTH_SECRET`. Enforced: `src/env.ts` schema `superRefine`.
  - I29 The client address comes from `X-Forwarded-For` only past `TRUSTED_PROXIES`. Enforced: `src/server/http.ts`
    `clientIp` `limitKey`.
  - I30 Secrets kept in the database are sealed with AES-256-GCM under a key derived per purpose. Enforced:
    `src/server/seal.ts` `seal`.
  - I31 Every page gets a nonce CSP and security headers. Enforced: `src/proxy.ts` `proxy`; `src/server/http.ts`
    `contentSecurityPolicy` `securityHeaders`.
  - I32 The proxy log drops tokens in paths and query strings, Referer and Location. Enforced: `Caddyfile` `log`
    filter. Workflows default to no permissions. Enforced: `.github/workflows/release.yml` `permissions: {}`.
- sinks: container privileges, published image, logs

## Global invariants
- G1 Seats, stock and payments are decided inside a database transaction, never from client state. Enforced:
  `src/modules/orders/holds.ts` `holdSeats`; `src/modules/orders/checkout.ts` `checkout`;
  `src/modules/payments/payments.ts` `applyState`.
- G2 API errors are RFC 9457 with a stable code; unexpected errors are logged, not echoed to the client. Enforced:
  `src/api/app.ts` `handleErrors`.
- G3 API answers default to `Cache-Control: no-store`. Enforced: `src/api/app.ts` `createApi`.
