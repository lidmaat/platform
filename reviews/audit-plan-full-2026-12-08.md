# Full Spectrum Audit: Lidmaat Platform — General Repo Health

**Date**: 2026-12-08
**Mode**: Repo Health (broad codebase health check against conventions and best practices)
**Source**: working tree on branch `main` (commit 4e815dd), ~69,413 lines of TS/TSX under `src/`
**Lenses Run**: 10/10
**Lenses Skipped**: none

---

## Master Verdict: **APPROVE**

All 10 expert lenses independently returned APPROVE (one APPROVE WITH CHANGES from Design). No critical issues were found by any lens. The codebase is exceptionally disciplined for an early-stage project: architecture rules are machine-enforced (ESLint import boundaries, custom cycle checker), all CI gates pass (format, lint, types, OpenAPI sync, 584 unit tests), i18n parity is tested, no secrets in git, and every identified failure mode has a concrete handler. The findings below are polish — token fidelity nits, minor doc gaps, and hardening suggestions — none of which blocks shipping.

## Verdict by Lens

| # | Lens | Verdict | Critical | Recommendations |
|---|------|---------|----------|-----------------|
| 1 | Design Engineer | APPROVE WITH CHANGES | 0 | 5 (+2 low-severity changes) |
| 2 | UX Engineer | APPROVE | 0 | 5 |
| 3 | Frontend Engineer | APPROVE | 0 | 4 |
| 4 | Backend Engineer | APPROVE | 0 | 4 |
| 5 | Structural Engineer | APPROVE | 0 | 5 (1 high priority) |
| 6 | Repo Maintainer | APPROVE | 0 | 5 |
| 7 | Production Readiness | APPROVE | 0 | 7 |
| 8 | DX Engineer | APPROVE | 0 | 6 |
| 9 | Performance Engineer | APPROVE | 0 | 6 |
| 10 | Accessibility Engineer | APPROVE | 0 | 4 |

## All Critical Issues (Must Fix)

**None.** No lens found any critical/blocking issue.

## Cross-Cutting Concerns

Issues flagged by 2+ lenses — systemic observations:

| Concern | Flagged By | Root Cause | Unified Fix |
|---------|-----------|------------|-------------|
| **Scanner UI token fidelity** — hardcoded palette shades (`text-green-950`, `text-orange-950`, `text-red-950`, `text-white/85`) bypass the design token system in `scan-mode.tsx` and `verdict.ts` | Design Engineer (C1), Accessibility Engineer (C1) | Scanner verdict colors styled with raw Tailwind palette classes instead of semantic tokens; white-at-85% text also causes WCAG AA contrast failure on warning/danger tones | Replace palette shades with semantic tokens (`text-success` etc.) and use solid `text-white` for subtitle on verdict tones; add axe assertions to scan result states in e2e |
| **Hardcoded brand hex** — `fill="#0e5a66"` in seating editor glyph bypasses the `--brand` token | Design Engineer (C2) | One-off SVG fill in `editor-forms.tsx:234` not using the token class | Use `fill-brand` or pass zone color through existing `seatFill` logic |
| **Module-level dependency cycles** — `orders ⇄ payments`, `orders ⇄ mail`, `orders ⇄ realtime`, `auth ⇄ staff` at module granularity (file-level cycles are clean) | Structural Engineer (W1) | Modules import each other's internal files by design; `payments/payments.ts:9` imports the orders *barrel* while orders imports payments internals — one refactor from a hard cycle | Break the `payments → orders` barrel import first; add module-level cycle check |
| **Dark mode explicitly unsupported** — `dark:` variant hard-disabled, no `.dark` class ever set | Design Engineer, UX Engineer (R4), Accessibility Engineer | Deliberate deferral (docs/06 §2), correctly guarded against half-theme leaks | Add user-facing note in README/docs that dark mode is not yet supported |

## All Recommendations

| # | Recommendation | Lens | File(s) | Priority |
|---|---------------|------|---------|----------|
| 1 | Replace raw palette shades with semantic tokens in scanner UI | Design / A11y | `scan-mode.tsx`, `verdict.ts` | Medium |
| 2 | Fix white-at-85% contrast on scanner verdict tones (solid `text-white`) | A11y | `scan-mode.tsx:120,124-127,182-189` | Medium |
| 3 | Replace `fill="#0e5a66"` with `fill-brand` token in seating editor | Design | `editor-forms.tsx:234` | Low |
| 4 | Break `payments → orders` barrel import to prevent future hard cycle | Structural | `src/modules/payments/payments.ts:9` | High |
| 5 | Add module-level cycle detection (aggregate check-cycles per module) | Structural | `scripts/check-cycles.ts` | Medium |
| 6 | Add `mem_limit`/`pids_limit` to postgres, caddy, backup in compose.prod.yaml | Prod Readiness | `compose.prod.yaml` | Medium |
| 7 | Add paid-purchase return journey e2e test (checkout → pay/test → confirmed) | UX | `e2e/m2-buyer.spec.ts` | Medium |
| 8 | Map pg connection SQLSTATEs to 503 `database_unavailable` in API error handler | Backend | `src/api/app.ts:88-97` | Medium |
| 9 | Fix `email_log` stuck-queued after SMTP-accepted-but-mark-failed | Backend | `src/modules/mail/worker.ts:104-113` | Medium |
| 10 | Add `errors.revision_conflict` i18n key to nl.json and en.json | UX | `src/i18n/messages/{nl,en}.json` | Low |
| 11 | Add object URL revocation cleanup on unmount in event-image crop dialog | Frontend | `event-image.tsx:52-69` | Low |
| 12 | Add "Common commands" cheat-sheet (single test/lint file) to CONTRIBUTING.md | DX | `CONTRIBUTING.md` | Low |
| 13 | Add `.editorconfig` for non-VS-Code editors | DX | repo root | Low |
| 14 | Consider restic/rsync off-server backup hook | Prod Readiness | `compose.prod.yaml` | Low |
| 15 | Add axe assertions to scan-mode result states in e2e | A11y | `e2e/m5.spec.ts` | Low |
| 16 | Remove or mark 5 possibly-dead exports | Repo Maintainer | `src/core/orders.ts`, `permissions.ts`, `sign-out-button.tsx`, `payments.ts` | Low |
| 17 | Add direct unit tests for 5 untested core files | Repo Maintainer | `src/core/{errors,constants,orders,public-links}.ts`, `src/seating/rules.ts` | Low |
| 18 | Per-hold full-hall availability recount — consider incremental tracking | Performance | `src/modules/events/live-seats.ts`, `places.ts` | Low |
| 19 | Parallelize group check-in with `Promise.allSettled` | Performance | `use-order-group.ts:95-122` | Low |
| 20 | Add keyboard interaction unit test for seat map | A11y | `seat-map.test.tsx` | Low |

---

# Lens Reports

---

## 1. Design Engineer

**Verdict**: APPROVE WITH CHANGES

The design system is unusually disciplined: a single documented "Petrol" theme in `globals.css`, shadcn/ui primitives that consistently consume CSS tokens, deliberate dark-mode deferral, global reduced-motion support, and strong visual-state coverage.

### Files reviewed

| Area | Files |
|---|---|
| Theme | `src/app/globals.css` (187 lines, full); cross-checked against `docs/06-huisstijl.md` |
| UI primitives (19) | `src/components/ui/*.tsx` |
| Brand / shell | `brand.tsx`, `public-shell.tsx`, `src/core/organization.ts` (brandPalette) |
| Dashboard | `app-sidebar.tsx`, `page-parts.tsx`, `crud.tsx`, `filter-form.tsx`, `scan/*`, `failed-mails-alert.tsx` |
| Public | `public-shell.tsx`, `cart-summary.tsx`, `seat-picker.tsx`, `place-picker.tsx`, `checkout-form.tsx`, `pay-button.tsx`, `availability.tsx`, `announcer.tsx` |
| Seating | all 9 files in `src/components/seating/` |
| Layouts / error pages | `app/layout.tsx`, public + dashboard layouts, error/not-found/loading pages |

### Findings requiring changes (low severity)

| # | Location | Issue |
|---|----------|-------|
| C1 | `verdict.ts:51-53`, `scan-mode.tsx:143,283` | Raw palette shades (`text-green-950`, `text-orange-950`, `text-red-950`) bypass token layer; use `text-success`/`text-warning`/`text-danger` |
| C2 | `editor-forms.tsx:234` | `fill="#0e5a66"` hardcodes petrol; use `fill-brand` token |

### Design System Compliance

- **Token architecture: excellent.** Full Petrol palette in `:root`; shadcn tokens aliased onto brand values; `@theme inline` exposes them as Tailwind colors plus derived radius scale.
- **Token fidelity: 9/10** (two exceptions C1, C2). Only 12 hardcoded hex values found, all in seating SVG (documented as contrast-computed) or provider brand colors.
- **Component consistency:** all 19 primitives use `cn()` + cva, `data-slot` attributes, token classes. `focus-visible` rings uniform.
- **Brand handling:** org brand override via `brandPalette()` with contrast-checked derivation (≥4.5:1 against ground).

### Visual State Coverage matrix

| State | Coverage |
|-------|----------|
| Hover | ✅ Button variants, links, dropdown items, editor tools |
| Focus | ✅ `focus-visible:ring-3 ring-ring/50` on all primitives; skip links in both shells; native-control outline rule |
| Active | ✅ `active:translate-y-px` on button; `aria-expanded` states |
| Disabled | ✅ `disabled:pointer-events-none disabled:opacity-50` + `aria-busy={pending}` |
| Loading | ✅ Skeletons in loading.tsx + checkout; `LoaderIcon animate-spin`; sr-only `role="status"` |
| Error | ✅ `aria-invalid` on inputs; Alert destructive; ErrorView; scan kiosk `role="alert" aria-live="assertive"` |
| Empty | ✅ Public home, dashboard home, editor empty-plan, cart with €0 + disabled order button |

### Verdict Details

- **Token fidelity — 9/10.** One coherent token system; deductions for C1 and C2.
- **State coverage — 10/10.** All seven states covered deliberately with accessibility annotations.
- **Dark mode — N/A by design.** Safely deferred with `@custom-variant dark (&:is(.dark *))` guard.
- **Animation — 9/10.** tw-animate-css used consistently; global prefers-reduced-motion honored.
- **Consistency (public vs dashboard) — 10/10.** Shared content columns, skip-link patterns, primitives.

---

## 2. UX Engineer

**Verdict**: APPROVE

No critical UX issues. The interaction layer is unusually coherent: one shared form-error vocabulary, one live-region pattern, one unsaved-changes guard, one empty-state component, and copy that explains *why* and *what happens next*.

### User Journey Map

| Journey | Assessment |
|---------|------------|
| Discover (event grid → event page) | ✅ Empty state, price badges, SaleBadge with 8 states, permanentRedirect for changed slugs |
| Choose date (calendar) | ✅ Month calendar, sold-out struck through, sr-only full dates |
| Pick seats (SeatPicker) | ✅ SVG client-only, click=hold, SSE live updates, single-seat refusal with suggestions, "choose for me" dialog, keyboard arrows/+/-/drag |
| Places (PlacePicker) | ✅ ± steppers with aria-labels, live free-places count, maxPerOrder enforced |
| Basket (CartSummary) | ✅ Timer with 2-min warning, sr-only announcements, focus management after removal, sticky mobile bar |
| Checkout | ✅ Distinct loading/error/empty/expired states, draft in sessionStorage, price_changed re-confirmation |
| Order page (/t/[token]) | ✅ noindex, status banner, live SSE, QR as static SVG, PDF download |
| Scan at the door | ✅ Kiosk mode (fullscreen, wake lock, back-trapped), hold-to-exit, color-coded verdict, haptic+beep, aria-live assertive, group check-in, 12-item history |
| Box office (sell) | ✅ One transaction, seat_taken re-reads plan, single-seat override for staff |
| Admin CRUD | ✅ Shared FormDialog/ConfirmDialog/DataTable/EmptyState/IconButton/FilterForm |
| Admin home | ✅ Greeting, attention notifications, stat cards gated by permissions |
| Auth (login/2FA/forgot/reset/invite) | ✅ Uniform AuthCard, no account enumeration, 429 own message, 2FA with backup codes |

### Recommendations

| # | Finding | Location | Fix |
|---|---------|----------|-----|
| R1 | No e2e test for paid-purchase return journey | `e2e/m2-buyer.spec.ts` | Add spec: checkout → pay/test → confirmed + PDF, with axe |
| R2 | `revision_conflict` missing from i18n errors section | `nl.json`, `en.json` | Add `errors.revision_conflict` to both files |
| R3 | Seat-removal announcement reads stale cart in fast clicking | `seat-picker.tsx:260` | Derive seat name before await |
| R4 | Dark mode unsupported — add user-facing note | README / docs | Document that dark mode is not yet supported |
| R5 | Manual search hint not shown on idle camera view | `scan-parts.tsx`, `scan-mode.tsx` | Show manualHint on coarse pointers or no-camera devices |

### Interaction Consistency Check

| Pattern | Verdict |
|---------|---------|
| Form submit & pending | ✅ One submitHandler, shared hooks |
| Field-level API errors | ✅ errorField maps codes to fields, aria-invalid wiring, e2e-tested |
| Destructive actions | ✅ ConfirmDialog everywhere, focus return |
| Unsaved changes | ✅ useUnsavedGuard with autosave, beforeunload |
| Loading states | ✅ Consistent skeletons + role="status" |
| Error pages | ✅ ErrorView with digest, retry; bilingual global-error |
| Empty states | ✅ Consistent across all pages |
| Navigation | ✅ Permission-filtered sidebar, aria-current, skip links |
| Live regions | ✅ useAnnouncer polite, assertive in scan, role="status" on timers |
| Live updates | ✅ One useRoomStream + snapshot buffer, pacedRefresh on staff |
| i18n | ✅ 1922 keys in each file, zero drift (verified with jq) |

---

## 3. Frontend Engineer

**Verdict**: APPROVE

Zero `any`, zero `@ts-ignore`, all effects/listeners/timers cleaned up, real-time hooks correctly sequenced. ESLint/Prettier/tsc all clean.

### Render Path Analysis

| Area | Finding |
|------|---------|
| Memoization | useMemo ×57, useCallback ×37, deps complete; seat map labels memoized per plan |
| High-frequency input | Pointer pan writes viewBox via ref, commits on pointer-up (deliberate render avoidance) |
| Heavy derived work | useDeferredValue(layout) keeps plan validation off drag path |
| Navigation | startTransition wraps router.replace in filter form |
| Effect re-subscription | Handlers in refs, SSE effect depends only on room |

### Type Safety Assessment

- **0** explicit `any` / `as any` in `src/`
- **0** `@ts-ignore` / `@ts-expect-error` / `@ts-nocheck`
- **6** non-null assertions, all guarded by length checks
- **~54** `as` assertions, dominated by shadcn CSSProperties casts + 3 documented cases
- API client fully typed from generated OpenAPI document

### Recommendations

| # | Issue | Location | Suggestion |
|---|-------|----------|------------|
| R1 | Object URL not revoked on unmount during crop dialog | `event-image.tsx:52-69` | Add unmount cleanup with URL revocation |
| R2 | router.refresh() per SSE message without pacing | `order-live.tsx:13-18` | Reuse pacedRefresh from lib/live.ts |
| R3 | Math.random() in useState initializer → hydration mismatch on skeleton width | `ui/sidebar.tsx:517-519` | Compute width in effect (cosmetic) |
| R4 | Dynamic next-intl key access cast as never | `lib/forms.tsx:76-77` | Consider typed errorCodes union |

---

## 4. Backend Engineer

**Verdict**: APPROVE

Middleware chain correctly ordered, every money/seat/stock decision inside correctly-locked transactions, side effects commit-gated, webhook verification cryptographically sound. No critical issues.

### Error Path Analysis

| Failure | Behavior | Verdict |
|---------|----------|---------|
| DB down | /health → 503; API → 500 internal_error (could be 503, see R1); pool self-heals | ✅ Good |
| SMTP down | Mail queued async, retries ~3h, /health/worker → mail_late after 15min | ✅ Excellent |
| Payment provider down | 502 payment_provider_error; reconcile job recovers missed webhooks | ✅ Excellent |
| Realtime listener lost | Exponential backoff, resync() on reconnect | ✅ Good |
| Shutdown mid-request | 503 + Retry-After, drain 5s, queue stop 15s, total under 25s watchdog | ✅ Complete |
| Worker stalled | Heartbeat + self-exit after 5min; web warns every 5min | ✅ Good |

### Resource Lifecycle Audit

| Resource | Handling |
|----------|----------|
| pg pool (10 conns) | processState singleton, graceful end, error listener, timeouts |
| pg-boss queue | Graceful stop with timeout, inTransaction for commit-gated jobs |
| Realtime LISTEN | Backoff reconnect, stopRealtime on shutdown |
| Web-singleton lock | Advisory lock, re-taken with backoff, process exits if lost |
| SMTP transport | Lazy singleton, close on worker stop, timeouts |
| SSE streams | Limiter before DB, backlog cap 64, session re-check 60s |
| Rate-limit state | processState maps, O(1) eviction at 10k keys |
| Process signals | once handlers, uncaughtException → clean shutdown, 25s watchdog |

### Recommendations

| # | Recommendation | Location |
|---|---------------|----------|
| R1 | Map pg connection SQLSTATEs to 503 database_unavailable | `src/api/app.ts:88-97` |
| R2 | Fix email_log stuck-queued after SMTP-accepted-but-mark-failed | `src/modules/mail/worker.ts:104-113` |
| R3 | Consider bounding per-row work in expireCarts batch | `src/modules/orders/holds.ts:528-552` |
| R4 | Replace 200ms DB poll in waitForStart with LISTEN/NOTIFY | `src/modules/payments/payments.ts:216-226` |

---

## 5. Structural Engineer

**Verdict**: APPROVE

Architecture is exactly what docs promise and machine-enforced: ESLint import boundaries, custom Tarjan SCC cycle checker, client-bundle leak test. All gates pass.

### Dependency Map

```
src/app, src/components        UI (Next.js pages, shadcn/ui)
src/lib, src/i18n              browser helpers, translations
src/api                        Hono HTTP API under /api/v1
        ▼  (barrel-only module imports, no @/db)
src/modules/<domain>           13 domains: rules + DB (no React/Next)
        ▼
src/db + src/server            Drizzle pool/schema + process code
        ▼
src/core + src/seating         pure rules, zero framework/DB imports
```

### Boundary Crossing Analysis

All enforcement passes: zero @/db imports outside allowed areas, zero React/Next in core/modules (except 2 documented exceptions), zero module internals imported outside barrels (except 3 allowed exceptions). No "use server" anywhere.

### Watch items

| # | Finding | Risk |
|---|---------|------|
| W1 | Module-level cycles: orders⇄payments, orders⇄mail, orders⇄realtime, auth⇄staff | payments/payments.ts:9 imports orders barrel — one refactor from hard cycle |
| W2 | src/db depends on src/server (logger, process-state) | Inversion; currently justified |
| W3 | Dev/test routes in prod tree (app/test, pay/test) | Runtime-guarded, not file-placed |
| W4 | Mixed barrel style across module index.ts files | Cosmetic |

### Recommendations

| Priority | Recommendation |
|----------|---------------|
| High | Break payments→orders barrel import |
| Medium | Add module-level cycle check |
| Medium | Restrict @/server imports from app/components in ESLint |
| Low | Move dev routes out of prod tree |
| Low | Unify index.ts barrel style |

---

## 6. Repo Maintainer

**Verdict**: APPROVE

All automated gates pass: format ✅, lint ✅, cycles ✅ (337 files), types ✅, OpenAPI sync ✅, 584 unit tests ✅, i18n parity ✅ (1922 keys each), no secrets in git ✅.

### Convention Compliance Checklist

All conventions from AGENTS.md/CONTRIBUTING.md verified compliant: Conventional Commits, English code/Dutch docs, Hono /api/v1 no server actions, RFC 9457 errors, uuidv7 PKs not in URLs, single-tenant, pure core/modules (ESLint-enforced), barrel imports, i18n nl-source, money in cents, migrations committed, test naming, pnpm check before PR.

### Recommendations

| # | Finding | Location |
|---|---------|----------|
| R1 | 5 possibly-dead exports | orders.ts, permissions.ts, sign-out-button.tsx, payments.ts |
| R2 | 5 core files without direct unit tests | errors.ts, constants.ts, orders.ts, public-links.ts, rules.ts |
| R3 | One TODO in src/env.ts:121 | Link to issue to prevent staleness |
| R4 | Working tree has uncommitted changes (scanner refactor) | Run pnpm check before commit |
| R5 | ~52 of last 200 commits non-conventional (mostly old/merges) | Optionally add commitlint to CI |

---

## 7. Production Readiness

**Verdict**: APPROVE

Unusually mature operational engineering: strict fail-fast env validation, single-writer advisory lock, graceful drain with consistent timeout budgets, heartbeat-based worker watchdogs, structured redacted logging, sealed secrets, pinned/integrity-checked builds, non-root multi-stage image.

### Failure Mode Analysis

| Failure | Handling |
|---------|----------|
| DB down at boot/runtime | Exit 1 → container restart; /health → 503; pool self-heals; API → 500 |
| SMTP down | Retries ~3h; /health/worker → mail_late after 15min; STARTTLS enforced |
| Disk full | Write-probe at boot; log rotation caps growth |
| Memory pressure | mem_limit app 1g / worker 512m; rate-limiter O(1) eviction |
| Worker stalls | Heartbeat + self-exit 5min; container healthcheck; web warns |
| Deploy mid-checkout | Drain 5s + queue 15s, inside Docker 30s grace |
| Second web process | Advisory lock refuses; lost lock → shutdown |
| Leaked BETTER_AUTH_SECRET | AES-256-GCM seals; rotation via _PREVIOUS; README runbook |

### Recommendations

| # | Recommendation | Priority |
|---|---------------|----------|
| R1 | Add mem_limit/pids_limit to postgres, caddy, backup | Medium |
| R2 | Consider off-server backup hook (restic/rsync) | Medium |
| R3 | Consider read_only root FS on app container | Low |
| R4 | Add edge-level security headers in Caddyfile | Low |
| R5 | Emit startup config summary log line | Low |
| R6 | Document monitoring contract in README | Low |
| R7 | Add PORT to env.ts schema | Low |

---

## 8. DX Engineer

**Verdict**: APPROVE

Errors are designed objects with stable codes, docs anticipate failure modes, CI gates match docs, and tests enforce documentation/i18n consistency.

### Error Message Audit

| Surface | Quality |
|---------|---------|
| Domain error catalog (errors.ts, 118 codes) | ⭐ Excellent — each [status, human detail], grouped by domain |
| RFC 9457 problem shape | ⭐ Excellent — type/title/status/code/detail/errors/requestId |
| Env validation | ⭐ Excellent — fails loudly with prettified errors, actionable messages |
| no-console enforcement | ⭐ Excellent — only 10 console.* in whitelisted files |
| Client-side problem text | ⭐ Excellent — single useProblemText with fallbacks |
| i18n error coverage | ⭐ Excellent — test enforces every page-visible code has nl+en message |

### Developer Journey (first-day)

1. README → 5 annotated commands ✅
2. Seed script (idempotent, prod-guarded, prints password once) ✅
3. Script table matches package.json 1:1 ✅
4. Architecture rules machine-enforced via ESLint ✅
5. OpenAPI regeneration with CI gate ✅

### Recommendations

| # | Recommendation | Where |
|---|---------------|-------|
| 1 | Add "Common commands" cheat-sheet (single test/lint file) | CONTRIBUTING.md |
| 2 | Add .editorconfig | repo root |
| 3 | Add pointer in AGENTS.md to CLAUDE.md/CONTRIBUTING.md | AGENTS.md |
| 4 | Add pnpm dev:reset or document clean-database reset | README |
| 5 | Note path-filter support in README script table | README.md |
| 6 | Add load-test script to README table | README.md |

---

## 9. Performance Engineer

**Verdict**: APPROVE

No critical performance defects. Every hot path has explicit resource bounding; complexity-sensitive algorithms are linear with memoization.

### Resource Budget Table

| Resource | Limit | Where |
|----------|-------|-------|
| DB pool | 10 conns, 10s timeout | db/index.ts |
| SSE streams | 5000 total / 20 per IP | realtime.ts |
| SSE backlog | 64 writes → abort | realtime.ts |
| Rate-limiter keys | 10k max, O(1) eviction | throttle.ts |
| NOTIFY payload | 7900 bytes | live-seats.ts, hub.ts |
| Scan API | 60/min/staff, ≤600px region, ≤10 decodes/s | middleware.ts, use-scan-session.ts |
| PDF rendering | 1 concurrent, LRU cache 64/32MB | render-pdf.ts |
| Uploads | 10MB max, 50MP cap | files.ts |
| List endpoints | 50/page | orders.ts, audit.ts |

### Hot Path Analysis

All examined hot paths (live seats, scanner, SSE fan-out, seat holds, file I/O, seat map rendering) are linear or bounded. No O(n²), no sync I/O in request paths, no unbounded listener growth.

### Recommendations

| # | Finding | Location |
|---|---------|----------|
| R1 | Per-hold full-hall availability recount O(seats) | live-seats.ts, places.ts |
| R2 | SSE session re-check every 60s could be staggered | realtime.ts:74-95 |
| R3 | Group check-in sequential awaits | use-order-group.ts:95-122 |
| R4 | DB lookup per media request | media route.ts |
| R5 | Editor pan re-renders per pointermove | editor-canvas.tsx:369-373 |
| R6 | Hold tracker eviction worst-case O(networks) | throttle.ts:211-218 |

---

## 10. Accessibility Engineer

**Verdict**: APPROVE

Deliberate, systematic accessibility: Base UI primitives (focus trapping, Escape, aria-modal, roving focus), custom SVG seat map with full keyboard support, ~25 aria-live regions, skip links, computed WCAG contrast guarantee for org brand colors, prefers-reduced-motion, axe-core WCAG 2.2 AA in e2e.

### Keyboard Navigation Walkthrough

| Surface | Result |
|---------|--------|
| Public pages skip link | ✅ |
| Dashboard skip link + sidebar toggle | ✅ |
| Seat map (arrows, +/-/zoom, Enter/Space, roving tabindex, labels) | ✅ Excellent |
| Seating editor (role=application, scoped shortcuts) | ✅ |
| Scanner (hold-to-exit keyboard, manual search role=search) | ✅ |
| Basket/place pickers (focus rescue after removal) | ✅ |
| Menus/dialogs/sheets (Base UI roving, typeahead, Escape) | ✅ |
| Clickable non-buttons | ✅ 0 hits |

### ARIA Checklist

All items pass: dialog focus trap/aria-modal, form labels with aria-invalid/aria-describedby, icon-only buttons labeled, ~25 live regions, table scope attributes, aria-current, decorative aria-hidden, tooltip ARIA, image alt text.

### Color Contrast Analysis

All primary pairs pass WCAG AA (≥4.5:1). Org brand color programmatically enforced ≥4.5:1. **One failure:** white text at 85% opacity on scanner verdict tones (3.83–4.08:1 on warning/danger/success).

### Critical issue

| # | Issue | Location | Severity |
|---|-------|----------|----------|
| C1 | White/85% text + bg-white/15 chip below 4.5:1 on scanner verdict tones | scan-mode.tsx:120,124-127,182-189 | Medium (WCAG 1.4.3) |

### Recommendations

| # | Recommendation | Location |
|---|---------------|----------|
| R1 | Fix C1: solid text-white on verdict tones, contrasting chip bg | scan-mode.tsx |
| R2 | Add axe assertions to scan result states | e2e/m5.spec.ts |
| R3 | Add keyboard interaction unit test for seat map | seat-map.test.tsx |
| R4 | Consider role="group" vs role="application" on editor canvas | editor-canvas.tsx:506 |
