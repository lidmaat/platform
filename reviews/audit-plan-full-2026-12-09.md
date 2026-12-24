# Full Spectrum Audit: Lidmaat Platform — General Repo Health (follow-up)

**Date**: 2026-12-09
**Mode**: Repo Health (broad check against conventions and best practices)
**Source**: `platform/` working tree (Next.js 16, Hono API, Drizzle/Postgres, pg-boss), ~400 files under `src/`
**Lenses Run**: 10/10 (Backend lens adapted from Rust/Tauri to server-side TypeScript, as chosen)
**Lenses Skipped**: none

> **How this audit was done, and its limits.** The previous full audit (2026-12-08) is kept as `reviews/audit-plan-full-2026-12-08.md`. This run is a **follow-up**: I re-verified that audit's open findings against the current files and read about 40 high-risk files in full (payments, holds, scan, queue, middleware, proxy/CSP, media route, rich text, Docker/Compose/Caddy, CI, scanner UI, seat map). The lens criteria were applied directly rather than by invoking the ten `audit-as-*` skills one by one (those are written for a Tauri app, so Tauri-specific checks were replaced by Next.js/Hono equivalents). Roughly a tenth of the files were read; anything not listed under "Files reviewed" is unaudited. **Update 2026-12-09 (later): the fixes below were made in the working tree (nothing committed) and verified with `pnpm check` (112 test files, 1189 tests), `pnpm build` and `pnpm e2e` (21 tests, run in `nix develop`).**

---

## Master Verdict: APPROVE

No critical issues. The security- and money-critical paths I read (payment start/confirm, seat holds, ticket scanning, CSRF, CSP, rich-text sanitising, webhook signature checks, queue retries) are carefully built: provider calls happen outside transactions, state changes are re-checked under row locks, and side effects ride the transaction. Every recommendation of this audit is now fixed or consciously left open (see "All Recommendations"). What stays open on purpose: the `waitForStart` cap in the payment code (not touched, by your choice), the paid-purchase e2e journey (removed on purpose in db9c372: the e2e server runs as production, where the test payment provider is refused), and the large-file split.

## Status of the previous audit's findings (verified in code today)

| Prior # | Finding | Status | Evidence |
|---|---|---|---|
| 1, 2 | Scanner raw palette shades and white-at-85% contrast | **Fixed** | No `*-950` or `white/85` classes left in `src/components/dashboard/scan/` |
| 3 | `fill="#0e5a66"` in seating editor | **Fixed** | `editor-forms.tsx` uses `var(--brand)` |
| 4 | Barrel import in payments | **Already fine** | `src/modules/payments/payments.ts` imports from `orders/confirm`, `orders/live`, `orders/token` directly, not the barrel |
| 5 | Module-level cycle detection | **Fixed** | `scripts/check-cycles.ts:95-110` builds a module graph |
| 6 | Memory/pids limits on postgres, caddy, backup | **Fixed** | `pids_limit` and `mem_limit` on every service in `compose.prod.yaml` |
| 7 | e2e paid-purchase journey | **Not fixed on purpose** | Added in 7d8ca96, removed in db9c372: the e2e server runs as production and refuses the test provider (`src/env.ts`); covered by `src/modules/payments/payments.int.test.ts` |
| 8 | DB-unavailable errors mapped to 503 | **Fixed** | `src/api/app.ts:88-110` (`PG_CONNECTION_LOST`, `database_unavailable`) |
| 9 | `email_log` stuck queued after send | **Fixed** | `src/modules/mail/worker.ts:104-135` (`sent_unlogged` fallback) |
| 10 | `errors.revision_conflict` i18n key | **Moot** | The code is not used anywhere in `src/` any more |
| 11 | Object URL revocation in crop dialog | **Fixed** | `event-image.tsx`: a `useEffect` cleanup revokes the preview URL when the choice is replaced, closed or the page unmounts. `settings/image-field.tsx` makes no object URL; the only other one (`two-factor-section.tsx`) is revoked after 1 s |
| 12, 13 | CONTRIBUTING cheat-sheet, `.editorconfig` | **Fixed** | Both added in the working tree |
| 14 | Backup ships dumps off the host? | **Open by design** | The `backup` service writes to `./backups` only; the compose header and README say to copy that folder off the machine. No off-host shipping is built in |
| 15 | Dead exports | **Fixed** | Removed unused `SignOutButton` (the `useSignOut` hook stays) and `isPermission`. Two unused exported *types* (`OrderLineKind`, `CheckInDirection`) were left: harmless, and they name the matching constant arrays |
| 16 | Untested core files | **Fixed** | Added `core/errors.test.ts`, `core/orders.test.ts`, `core/public-links.test.ts`, `core/constants.test.ts`, `seating/rules.test.ts` |
| 17 | Seat-map keyboard test | **Covered elsewhere** | No DOM test environment (jsdom) in the repo. Arrow-key navigation is covered by `e2e/m1.spec.ts` and the `nearestSeat` unit tests in `seating/geometry.test.ts` |
| 18 | Scanner result states axe check | **Fixed** | `e2e/m5.spec.ts` runs axe on the "Mag binnen" and "Al binnen" result screens |
| 19, 20 | Perf and extra a11y tests | **Not re-checked** | Outside the files read |


## Verdict by Lens

| # | Lens | Verdict | Critical | Recommendations |
|---|------|---------|----------|-----------------|
| 1 | Design Engineer | APPROVE WITH CHANGES | 0 | 1 |
| 2 | UX Engineer | APPROVE | 0 | 1 |
| 3 | Frontend Engineer | APPROVE | 0 | 2 |
| 4 | Backend Engineer (server-side TypeScript) | APPROVE | 0 | 3 |
| 5 | Structural Engineer | APPROVE | 0 | 1 |
| 6 | Repo Maintainer | APPROVE | 0 | 3 |
| 7 | Production Readiness | APPROVE | 0 | 4 |
| 8 | DX Engineer | APPROVE | 0 | 2 |
| 9 | Performance Engineer | APPROVE | 0 | 2 |
| 10 | Accessibility Engineer | APPROVE | 0 | 2 |

## All Critical Issues (Must Fix)

**None.**

## Cross-Cutting Concerns

| Concern | Flagged By | Root Cause | Unified Fix |
|---|---|---|---|
| **Single-process assumptions** — rate limits, hold tracker and realtime hub live in process memory | Backend, Production Readiness, Performance, Structural | Deliberate (design doc 02 §2.13; `web-singleton` guards it) | **Done:** the rule is stated next to the `app` service in `compose.prod.yaml` and in the README ("Self-hosting"). Scale-out would need the state moved to Postgres first |
| **Supply-chain pinning is uneven** — was: Compose images tag-only, image build off in CI | Production Readiness, Repo Maintainer | — | **Done:** `postgres:18.7` and `caddy:2.11` are pinned by digest (Dependabot tracks docker-compose); the `image` CI job also runs for PRs that change `Dockerfile`, `docker/`, `compose*.yaml`, `Caddyfile` or `pnpm-lock.yaml`; CodeQL added |
| **Contributor ergonomics gap** — was: no command cheat-sheet and no `.editorconfig` | DX, Repo Maintainer | — | **Done:** both added |

## All Recommendations

| # | Recommendation | Lens | File(s) | Priority | Status 2026-12-09 |
|---|---|---|---|---|---|
| 1 | Replace `fill="#0e5a66"` with a token | Design | `editor-forms.tsx` | Low | **Fixed** |
| 2 | State "one `app` replica only" next to the service, and in README | Production / Backend | `compose.prod.yaml`, `README.md` | Medium | **Fixed** |
| 3 | Run the Docker image build in CI when Docker-related files change | Production | `.github/workflows/ci.yml` | Medium | **Fixed** (`image-changes` job, plain `gh`, no extra action) |
| 4 | Pin `postgres` and `caddy` images by digest in Compose | Production | `compose.prod.yaml` | Low | **Fixed** |
| 5 | Add a security scan to CI | Production | `.github/workflows/codeql.yml` | Low | **Fixed** (CodeQL, SHA-pinned; needs code scanning enabled on the repo) |
| 6 | Cap the payment-start wait (`START_WAIT_MS`, `waitForStart`) | Backend / Perf | `src/modules/payments/payments.ts` | Low | **Not fixed on purpose** (payment code left alone) |
| 7 | Confirm and fix object URL leak in the image crop dialog | Frontend | `event-image.tsx` | Low | **Fixed** (effect cleanup) |
| 8 | Add command cheat-sheet to `CONTRIBUTING.md` | DX | `CONTRIBUTING.md` | Low | **Fixed** |
| 9 | Add `.editorconfig` | DX / Maintainer | repo root | Low | **Fixed** |
| 10 | Resolve or ticket `TODO(domains)` | Maintainer | `src/env.ts:121` | Info | **Open** (waits for custom domains; per project rule no issue yet) |
| 11 | Consider splitting the largest files (`seating/edit.ts`, `editor-canvas.tsx`, `seat-picker.tsx`, `orders/holds.ts`) | Structural / Maintainer | those files | Low | **Open** (judgement call, no defect) |
| 12 | Keyboard-interaction unit test for the seat map | A11y | `seat-map.test.tsx` | Low | **Covered by e2e + `nearestSeat` tests** (no jsdom); a screen-reader pass by hand is still open |
| 13 | Run axe on scanner result states in e2e | A11y | `e2e/m5.spec.ts` | Low | **Fixed** |
| 14 | Re-check the older items 4, 7, 14–20 | All | see status table | Low | **Done** except 19–20 |


---

# Lens Reports

---

## 1. Design Engineer

**Verdict**: APPROVE WITH CHANGES

### Files reviewed

| Area | Files |
|---|---|
| Layout and theme | `src/app/layout.tsx` |
| Scanner | `components/dashboard/scan/verdict.ts`, `scan-mode.tsx` (token and contrast check) |
| Seating | `components/seating/seat-map.tsx`, `editor-forms.tsx` |
| Primitives | `components/ui/dialog.tsx` |

### Critical issues

None.

### Recommendations

| # | Location | Issue | Fix |
|---|---|---|---|
| D1 | `editor-forms.tsx:234` | Hardcoded `#0e5a66` bypasses the `--brand` token, so it will not follow an organisation's brand colour | Use `fill-brand`, or the existing seat fill logic |

### Design System Compliance

The previous audit's scanner findings (raw `*-950` shades, `white/85` contrast) are gone. Verdict styling now comes from `verdict.ts` without palette shades. I did not re-read `globals.css`, so the earlier token-fidelity rating is carried over, not re-verified.

### Visual State Coverage

Not re-audited. Carried over from the 2026-12-08 report (all seven states covered). The seat map exposes selected (`aria-pressed`) and unavailable (`aria-disabled`) states in the markup.

### Verdict Details

- Token fidelity: one known exception (D1).
- Dark mode: unsupported by design, unchanged.
- Animation and consistency: not re-checked.

---

## 2. UX Engineer

**Verdict**: APPROVE

### User Journey Map (spot-checked paths)

| Journey | Assessment |
|---|---|
| Pay for an order | ✅ Idempotent start: double click yields one payment; a buyer in the banking app keeps seats until the payment expires plus a grace period; "payment is being checked" is a distinct, honest state instead of silently starting a second payment |
| Order expiry mid-payment | ✅ If the hold ran out while the provider was asked, the buyer never gets a pay link for seats someone else may own (`stillHeld`) |
| Scan at the door | ✅ Result kinds are explicit (`ok`, `duplicate`, `wrong_performance`, `invalid`) and every result except invalid is recorded |
| Seat selection | ✅ Keyboard arrows on the seat map, group with a help text |

### Recommendations

| # | Finding | Fix |
|---|---|---|
| U1 | Prior items (paid-purchase e2e journey, manual-search hint on idle scanner) not re-checked | Re-verify in `e2e/` and `scan-parts.tsx` |

### Interaction Consistency Check

Not re-audited beyond the paths above; the earlier report's shared-form, dialog and announcer patterns are carried over.

### Verdict Details

No new UX problems found in the files read.

---

## 3. Frontend Engineer

**Verdict**: APPROVE

### Render Path Analysis

Not repeated in full. The seat map keeps a roving `tabIndex` (focused seat 0, others -1) and handles keys on the SVG; the live-update hook is `src/lib/live.ts`.

### Type Safety Assessment

`rg`-style checks were limited to `eslint-disable` and TODO markers: **0** `eslint-disable` comments in `src/`, and one `TODO` (`src/env.ts:121`). This supports the earlier "zero `any` / `@ts-ignore`" claim but I did not re-count `any`.

### Recommendations

| # | Issue | Fix |
|---|---|---|
| F1 | No `revokeObjectURL` anywhere in `src/` | Open the crop dialog and revoke on unmount if it creates object URLs |
| F2 | Several 18–31 KB client components | Split when next touched (see Structural) |

### Verdict Details

No blocking issues. Zero lint suppressions is notable.

---

## 4. Backend Engineer (server-side TypeScript, adapted from Rust/Tauri)

**Verdict**: APPROVE

### Error Path Analysis

| Path | Finding |
|---|---|
| API errors | RFC 9457 problems with stable codes; unknown errors become `internal_error` with the framework message withheld; DB outage becomes 503 `database_unavailable` |
| Payment start | Provider is called **outside** any transaction; the row is written `open` first, then promoted to `pending`; failures mark it `failed` guarded by `status = 'open'` |
| Webhooks (Stripe) | `constructEvent` with the webhook secret |
| Webhooks (Bancontact Pay) | Detached JWS-style signature verified with `node:crypto` `verify` against a public key; malformed header rejected |
| Mail | 11 attempts with backoff; if the send succeeded but the log update fails, the row ends `sent_unlogged` instead of being resent |
| Rich text | Whitelist sanitiser with node, depth and text caps; links limited to http(s)/mailto; images only by uploaded file id |

### Resource Lifecycle Audit

| Resource | Lifecycle | Finding |
|---|---|---|
| DB transactions | Row locks on `order` then `payment`, same order everywhere | ✅ Consistent lock ordering avoids deadlocks |
| pg-boss | `ensureQueue` tolerates web and worker creating a queue concurrently; web only sends, worker supervises | ✅ |
| Request body | `limitBody` buffers at most the limit when there is no Content-Length | ✅ |
| Rate limiters | In process memory, keyed per IP or staff id | ⚠️ Correct only with one web process (see cross-cutting concern) |

### Recommendations

| # | Issue | Fix |
|---|---|---|
| B1 | Single-process limiters and realtime hub are not stated in the deployment file | Document "one app replica" |
| B2 | Second click on "pay" can wait up to 20 s inside the request (`START_WAIT_MS`) | Return a "starting" status after about 5 s and let the client poll |
| B3 | `proxy.ts` only checks that a session cookie exists before the dashboard | Fine because pages verify the session (documented). Keep that invariant when adding new dashboard routes |

### Verdict Details

Strong. No unsafe patterns found; transaction boundaries and idempotency are deliberate.

---

## 5. Structural Engineer

**Verdict**: APPROVE

### Dependency Map

Layering as documented in `CLAUDE.md`: `core` (pure) → `modules/<domain>` → `api/routes` → `app`. Process code is in `server/`, browser helpers in `lib/`. ESLint enforces the boundaries, and `check-cycles.ts` now also tracks module-level cycles.

### Boundary Crossing Analysis

`payments/payments.ts` now imports `orders/confirm`, `orders/live` and `orders/token` by file, not through the `orders` barrel. The `orders ⇄ payments` module cycle still exists in principle (tolerated and tracked by design).

### Recommendations

| # | Issue | Fix |
|---|---|---|
| S1 | Very large files (`seating/edit.ts`, `orders/holds.ts`, `editor-canvas.tsx`) | Split along natural seams when next changed |

### Verdict Details

Architecture is machine-enforced and matches the written rules.

---

## 6. Repo Maintainer

**Verdict**: APPROVE

### Convention Compliance Checklist

| Convention (from `CLAUDE.md`) | Result |
|---|---|
| No server actions, logic in plain functions | ✅ routes in `src/api/routes` stay thin in the files read |
| UUIDv7 keys not in public URLs | ✅ order access uses a hashed token (`hashToken`); media uses keys |
| Side effects in the transaction (`queueEmail(mail, tx)`, `publish(..., tx)`) | ✅ seen in payments and scan |
| Money in integer cents | ✅ `amountCents`, `totalCents` |
| `pnpm check` is the gate | ✅ matches CI job; not run here |
| Lint suppressions | ✅ none in `src/` |

### Reuse Opportunities

None new.

### Recommendations

| # | Issue | Fix |
|---|---|---|
| M1 | No `.editorconfig` | Add one matching Prettier |
| M2 | `TODO(domains)` in `env.ts:121` | Ticket it or reference the design doc |
| M3 | Compose images not digest-pinned while Dockerfile is | Pin by digest |

### Verdict Details

Exceptionally consistent; two rules in `CLAUDE.md` (Dutch with the maintainer, no commits by Claude) are process rules I followed here: nothing was committed or changed in the repo except this review file.

---

## 7. Production Readiness

**Verdict**: APPROVE

### Failure Mode Analysis

| Failure | Handling |
|---|---|
| Postgres down | API returns 503; healthchecks on postgres and worker; services `restart: unless-stopped` |
| Worker stalls | Worker exits itself after 5 minutes without its minutely job; Compose restarts it; healthcheck reads a heartbeat |
| SMTP outage during a sale | Retries for about three hours |
| Provider slow/unreachable | Payment marked `failed` or "being checked"; reconcile job runs on its own queue so it cannot hold up cart expiry |
| Missed webhook | Provider re-asked on refresh and by the reconcile job |
| Logs leaking secrets | Caddy access log strips tokens from paths, query strings, `Referer` and `Location`; API log records the route pattern, not the path |

### Environment Checklist

| Item | Status |
|---|---|
| Containers drop all capabilities, memory and pids limits | ✅ |
| Upload cap | ✅ Caddy 11 MB vs app 10 MB |
| Env validation | ✅ `src/env.ts` with tests (not re-read in full) |
| `.env` ignored, `.env.example` tracked | ✅ `.gitignore` lines 37-38 |
| Image build checked in CI | ⚠️ Off unless `vars.BUILD_IMAGE == 'true'` |
| Security scan | ⚠️ Only `pnpm audit --prod`; no code or secret scan |
| Compose images | ⚠️ Tag-only |

### Recommendations

| # | Issue | Fix |
|---|---|---|
| P1 | Docker build only checked at release | Run when Docker files change |
| P2 | Add CodeQL or gitleaks | One extra workflow |
| P3 | Pin `postgres:18.7`, `caddy:2.11` by digest | Dependabot proposes updates |
| P4 | Off-server backups (carried over from prior audit, not re-checked) | Confirm the backup service ships dumps off the host |

### Verdict Details

Operationally mature for a pre-1.0 project.

---

## 8. DX Engineer

**Verdict**: APPROVE

### Error Message Audit

| Surface | Finding |
|---|---|
| API errors | Stable `code` plus a plain sentence ("Sign in first.", "Requires the permission …") |
| 429 | "Too many requests. Wait a moment and try again." |
| Env/boot | Validated in `src/env.ts` (not re-read) |

### Developer Journey

`CLAUDE.md` and `AGENTS.md` give rules and the `pnpm check` gate; code comments reference design docs by number, which helps tracing intent. Gaps: no short command cheat-sheet for running a single test, and no `.editorconfig`.

### Recommendations

| # | Issue | Fix |
|---|---|---|
| X1 | No cheat-sheet in `CONTRIBUTING.md` | Add `pnpm vitest run path`, `pnpm test:unit`, `pnpm e2e -g name` |
| X2 | No `.editorconfig` | Add |

### Verdict Details

Good. Heavy reliance on external design docs (`../docs/platform/`) means a contributor without the docs repo loses context; mention that in `CONTRIBUTING.md`.

---

## 9. Performance Engineer

**Verdict**: APPROVE

### Resource Budget

| Resource | Budget | Note |
|---|---|---|
| App / worker / Postgres / Caddy / backup memory | 1g / 512m / 1g / 128m / 512m defaults, overridable | ✅ explicit |
| Request body | 2 MB for seating plans, 10 MB uploads | ✅ |
| Public media | `max-age=31536000, immutable`, ETag, 304 support | ✅ |
| Realtime stream | Excluded from compression in Caddy | ✅ |

### Hot Path Analysis

| Path | Finding |
|---|---|
| Sale start (many buyers at once) | Per-IP limits on baskets (20 per 10 min) and checkout (10/min); provider calls outside transactions so no lock is held during network I/O; k6 script exists (`load:sale`) |
| Payment start retry | Poll loop up to 20 s per waiting click (see B2) |
| Availability recount per hold | Carried over from prior audit, not re-checked |

### Recommendations

| # | Issue | Fix |
|---|---|---|
| E1 | Bounded but long server-side wait in `waitForStart` | Shorten and let the client poll |
| E2 | Re-run `pnpm load:sale` after payment changes and record results in docs | Nothing measured in this run |

### Verdict Details

No performance defects found by reading; nothing was measured.

---

## 10. Accessibility Engineer

**Verdict**: APPROVE

### Keyboard Navigation Walkthrough (from code, not run)

Seat map: one focusable seat at a time (roving tabindex), key handling on the SVG, zoom buttons with labels. The seat picker moves focus to a heading when the last ticket is removed.

### ARIA Checklist

| Item | Status |
|---|---|
| Seat map group labelled and described (`aria-label`, `aria-describedby`) | ✅ |
| Seats: `role="button"` with `aria-pressed` and `aria-disabled`, or `role="img"` when not selectable | ✅ |
| Decorative SVG hidden (`aria-hidden`) | ✅ |
| Legend labelled | ✅ |
| Scanner contrast | ✅ prior failure no longer present in the code |
| Real screen-reader test of the seat map | ❓ not done |

### Recommendations

| # | Issue | Fix |
|---|---|---|
| A1 | No evidence of a keyboard unit test or screen-reader pass for the seat map | Add test, do one NVDA/VoiceOver pass |
| A2 | axe on scanner result states | Add to e2e |

### Verdict Details

Solid for what the code shows. Contrast was not measured by running the app.
