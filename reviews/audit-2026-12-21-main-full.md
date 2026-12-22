# Audit: main (HEAD 0c322ad) + uncommitted working tree

**Date**: 2026-12-21 · **Mode**: repo · **Lenses**: Security, Performance (light), Architecture (light), Production & Docker, Frontend (light) · **Skipped**: Accessibility & UX: no interactive UI in scope changed since the last UI review; not re-examined.

Out of scope: every branch ahead of `main` (`feat/mail-server-settings`, `audit/mistral-audit-fix`, `polish/editor-forms-details`, …).
The security-audit run of 2026-12-20 (`~/security-audit-skill/platform/run-1`) ran on `e72a23a`, which is `main` **plus**
`feat/mail-server-settings`. Its six SMTP findings (1, 2, 8, 9, 10 there) are about code that only exists on that branch and are
left out here. Its other five were re-checked against `main` and still hold (findings 2, 3, 5, 6, 7 below).

## Verdict: FIX FIRST
`main` itself has no Critical issue. The uncommitted change to `src/server/http.ts` fixes IP spoofing, but it introduces a High one:
an instance without `TRUSTED_PROXIES` now puts all clients into one shared rate-limit bucket, and a single stranger can then stop
payment webhooks and live updates for everyone. Make `TRUSTED_PROXIES` required in production before committing it.

## Findings

### High
1. **Empty `TRUSTED_PROXIES` puts every client into one rate-limit bucket** — `src/server/http.ts:17` (uncommitted), `src/env.ts:84-94` — Lens: Security / Production
   - **Problem:** `clientIp` now returns `undefined` when no proxy is trusted, so `limitKey` is `"unknown"` for every request.
     Nothing forces the setting: `.env.example` leaves it empty, and the README asks people running their own nginx/Traefik to set it
     but nothing checks that. On such an instance, all visitors share one counter for each limit (`src/api/middleware.ts:86-112`,
     `realtime.ts:43`):
     - The API allows 600 requests per minute for the whole instance, 10 checkouts per minute, and 20 new baskets per 10 minutes. A sale start fails within seconds.
     - There are 20 live-update streams in total. The 21st visitor gets nothing, and an attacker can hold all 20.
     - After 30 refused webhook calls per minute, `refusedCallbacks.refuseWhenOver` also refuses the real Stripe webhook (`src/api/routes/payments.ts:99`). One person posting junk to `/api/v1/webhooks/stripe` stops every payment confirmation.
     - The setup attempts share one counter too, so one stranger can lock out the owner's `/setup`.

     Before this change, the same misconfiguration instead let clients choose their own IP. Either way, an empty `TRUSTED_PROXIES` in production is wrong.
   - **Fix:** in `src/env.ts` `superRefine`, add an issue for `NODE_ENV === "production" && TRUSTED_PROXIES.length === 0` ("Lidmaat always runs behind a reverse proxy: list its address"). Loopback APP_URL may stay exempt for local production builds and the load test (it already sets `127.0.0.1/32`). Keep the http.ts change.
   - **If skipped:** a self-hosted instance behind its own proxy works in testing, then falls over at the first busy sale. A hostile visitor can stop payment confirmations at any time.

### Medium
2. **A demoted staff manager keeps their open invites for higher roles** — `src/modules/staff/index.ts:105`, `src/modules/staff/invites.ts:201-206` — Lens: Security
   - **Problem:** `canGrant` is only checked when an invite is created. `changeStaffRole` revokes the sender's invites only when the new role loses `staff.manage`, and `updateRole` does the same (`roles.ts:149`). `acceptInvite` never checks the inviter's current role again. Example: an admin sees a demotion coming and invites a second address of their own as admin. They are demoted to a role that keeps `staff.manage` but loses `roles.manage`/`settings.manage`. They can then accept the invite for up to 2 days and are admin again on the second account.
   - **Fix:** in `acceptInvite`, inside the transaction, load the inviter's current staff role and refuse (`invite_invalid`) when it is missing or `!canGrant(inviterRole, invitedRole)`. This one check covers role changes, role edits and removal.
   - **If skipped:** demoting someone does not fully take their power away for up to 2 days.

3. **CSV cells that contain a comma are not quoted, so the formula guard can be bypassed** — `src/core/csv.ts:16` — Lens: Security
   - **Problem:** `csvCell` only checks for a formula character at the start of the whole value, and only quotes cells that contain `";\n\r`. A buyer named `Jan,=HYPERLINK("https://evil","klik")` is written unquoted. A spreadsheet that splits on `,` reads the second part as a formula. That happens with the `?locale=en` export in an English-locale Excel, or a LibreOffice import with comma selected. The fields come from the public checkout (`safeText` allows commas).
   - **Fix:** quote on `/[";,\t\n\r]/`. A quoted field stays one cell under any separator. Add a test case for `"Jan,=1+1"`.
   - **If skipped:** staff exporting guest lists can run a formula that a buyer wrote.

### Low
4. **Anyone can lock a staff account out of password sign-in** — `src/modules/auth/index.ts:116-127`, `src/modules/auth/hooks.ts:26-34` — Lens: Security
   - **Problem:** 10 failed sign-ins for an address, from any IP, block that address for 15 minutes, and the correct password is refused too (`ACCOUNT_LOCKED`). With 10 requests every 15 minutes, a stranger keeps an admin out during a sale. SSO is not a way around it for accounts with 2FA.
   - **Fix:** count failures per `address|network` (the same key the reset limiter uses at hooks.ts:90), and keep a much higher per-address ceiling (e.g. 100) as the guard against distributed guessing.
   - **If skipped:** cheap targeted lockout of named staff.

5. **The per-account sign-in counter can be cleared by flooding the limiter with other addresses** — `src/core/security/throttle.ts:51-53,71` — Lens: Security
   - **Problem:** every 401, including for made-up addresses, adds a key. When `MAX_KEYS` is reached, the oldest key that is not blocked is evicted. That can be a victim's counter at 9/10. After about 10,000 junk attempts (spread over IPs to stay under Better Auth's per-IP limit) the guess count starts again.
   - **Fix:** if finding 4 is fixed, the per-address ceiling is high and this matters less. Otherwise, evict keys with `count === 1` first (a second insertion-ordered set).
   - **If skipped:** a slightly higher password-guessing rate against one account than designed.

6. **The name of an imported seating plan skips `safeText`** — `src/modules/venues/import-grid.ts:16`, `src/modules/venues/seating-plans.ts:106` — Lens: Security
   - **Problem:** `info.naam` is only `z.string().max(200)`. When the request has no `name`, this text becomes the plan name and the audit label. It can contain bidi overrides, line breaks and control characters, and it can be longer than `MAX_NAME_LENGTH`. React escapes it, so there is no XSS, but staff can be shown a misleading name.
   - **Fix:** in `importSeatingPlan`, parse the resolved name with the same `safeText(MAX_NAME_LENGTH)` rule the create and rename routes use.
   - **If skipped:** misleading plan names and audit labels.

7. **The dashboard origin is trusted for the whole API, not only for the SSO form** — `src/env.ts:146-150`, `src/api/middleware.ts:76` — Lens: Security
   - **Problem:** `DASHBOARD_ORIGIN` is added to `TRUSTED_ORIGINS`, which drives Better Auth's origin check *and* `requireSameOrigin` for every `/api/v1` mutation. Only `POST /api/auth/sso/consume` needs it. If the dashboard and an instance are same-site (e.g. both under one registrable domain), the cookies and `Sec-Fetch-Site: same-site` pass. Script on the dashboard (an XSS or a compromised dependency) can then make blind staff-API calls on any instance where the user is signed in.
   - **Fix:** keep `TRUSTED_ORIGINS` to APP_URL + EXTRA_DOMAINS. Allow the dashboard origin only on the SSO path (Better Auth `trustedOrigins` as a function of the request path, or skip the origin check in the plugin endpoint, whose token already proves the sender).
   - **If skipped:** a dashboard frontend bug widens into write access to instances.

8. **The dashboard token check is duplicated** — `src/modules/auth/sso-token.ts:33-80`, `src/modules/usage/token.ts:13-54` — Lens: Architecture
   - **Problem:** two copies of the same parse/`alg`/`kid`/signature/lifetime check (≈35 lines each). A fix to one (e.g. an `alg` or clock-skew change) can easily miss the other, and that check is the only gate in front of `/usage` and SSO.
   - **Fix:** one `verifyDashboardToken(token, { typ, keys, issuer, audience, now })` that returns the payload. SSO and usage each check their own claims (`sub`/`jti`/`role` vs `scope`). This deletes about 30 lines.
   - **If skipped:** drift between two security checks.

## Cross-cutting
- **Client identity behind a proxy** (findings 1 and 4/5): rate limits, the webhook guard, the setup guard, live streams and the audit IP all depend on one value, `limitKey`. They are only correct when `TRUSTED_PROXIES` is right. One startup check (finding 1) makes the setting impossible to forget. Then the per-IP keys in finding 4 can be trusted.

## Lens notes
### Security
Threat model:
- **Entry points:**
  - public: cart, checkout, payment start/refresh, order/ticket token pages, ticket PDF, seat-state, realtime stream, invite find/accept, `/setup`, `/usage`
  - provider webhooks
  - Better Auth `/api/auth/*` incl. `/sso/consume`
  - staff API with session cookie.
- **Trust boundaries:** buyer ↔ server (prices, seats and money are decided server-side), provider ↔ server (signature + re-fetch of status), dashboard ↔ instance (Ed25519 tokens), reverse proxy ↔ app (X-Forwarded-For).
- **Sensitive data:** buyer PII, order tokens, staff credentials and 2FA secrets, payment provider keys.
- **Attacker goals:** free tickets, someone else's order, staff takeover, blocking a sale.

| Area | Result |
|---|---|
| AuthN/session | PASS. Better Auth, idle and absolute session limit, 2FA, hashed reset tokens. Lockout: findings 4–5. |
| AuthZ | PASS. `defineRoute` defaults to staff. Every staff route has `perm` except `/files` (checked per purpose in the handler) and `/me` (own account). Invites: finding 2. |
| CSRF | PASS for cookie sessions (Origin + Sec-Fetch-Site). Scope too wide: finding 7. |
| SSO | PASS. EdDSA only, `kid` lookup, issuer/audience/lifetime, `jti` burned before lookup, staff-only, 2FA accounts refused, role from the instance and not from the token. |
| Payments | PASS. Signature over the raw body, livemode check, status re-fetched from the provider, amount + currency compared before confirming, idempotent events, order→payment lock order. |
| Checkout | PASS. Prices recomputed, `box_office_only` types refused, per-type limits under the performance lock, gap-free numbers in the transaction. |
| Injection/XSS | PASS. No `dangerouslySetInnerHTML`. Rich text is rendered as React nodes, links limited to http(s)/mailto, nonce CSP with `strict-dynamic`. CSV: finding 3. |
| Uploads/media | PASS. Permission per purpose, sharp re-encode, random keys, variant whitelist on serve. |
| Secrets | PASS. `.env*` is git- and docker-ignored, prod refuses a weak `BETTER_AUTH_SECRET` and `TEST_PAYMENTS=on`. |
| Rate limits / client IP | CONCERNS: finding 1. |

Not a finding: `simulateTestOutcome` (`src/modules/payments/test-bank.ts:16-21`) writes `providerData` before it checks `provider === "test"`. It only exists with TEST_PAYMENTS, which production refuses.

### Performance
Indexes cover every hot lookup: the token hash, provider payment id, `(performance, status, hold expiry)`, ticket code, and webhook `(provider, external id)`. Providers are asked outside transactions, and the live-seat messages are split by bytes. Known by design: in-memory limiters and a single web process (README, compose). The order-number counter row is held from the number until commit, which serializes the tail of each checkout. That is fine for gap-free numbering, and `scripts/load` measures it. No finding.

### Architecture
Layering is enforced (ESLint boundaries, `pnpm lint:cycles`). Routes are thin and logic lives in `src/modules`. `usage` → `auth/sso-token` is a reasonable module dependency. One duplication: finding 8.

### Production & Docker
- **Dockerfile:** pinned digests, pnpm tarball hash-checked, non-root, healthcheck, init expected.
- **compose.prod:** `cap_drop: ALL`, `no-new-privileges`, memory and pid limits, the app is only on the edge network, Caddy strips the client's XFF, the access log redacts tokens, Postgres runs with a non-superuser app role, backups have a health check plus an optional off-site copy with Object Lock.
- **Uncommitted `.gitignore`/`.dockerignore`:** correct. `*.sql` with `!drizzle/*.sql` matches every tracked migration (42), and no other tracked file is newly ignored.

### Frontend
CSP nonce from `src/proxy.ts`, `/dashboard` gated before routing and checked again on each page, `/test` → 404 in production, external links `noopener noreferrer`, the payment link comes from the server only. No finding.

## Not verified
- **`.github/workflows/release.yml` (uncommitted)** switches `uses: $/.github/workflows/ci.yml` back to `./…`. Commit `5cfa37f` deliberately set `$/` ("zizmor wants it, valid syntax"), and `41ea4b6` did the opposite. Which one starts without `startup_failure` can only be seen in a real Release run on GitHub. Run `zizmor .github/workflows` locally too.
- **Dashboard and instance domain layout:** whether hosted instances share a registrable domain with the dashboard decides how much finding 7 matters.
- **Dependency advisories:** not re-run today. Run-1 completed an OSV lookup on 2026-12-20 for the same lockfile (`~/security-audit-skill/platform/run-1/deps`).
- **`pnpm check`, `pnpm build`, `pnpm e2e`:** not run (no code changed in an audit). Only `src/server/http.test.ts` and `src/core/csv.test.ts` were run: 18/18 pass.
