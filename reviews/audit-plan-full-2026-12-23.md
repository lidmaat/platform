# Full Spectrum Audit: Lidmaat platform

**Date**: 2026-12-23
**Mode**: Repo Health
**Source**: branch `development` at `306592d`
**Lenses Run**: 10/10
**Lenses Skipped**: none (the Rust/Tauri parts of the lenses were read as their Hono/Drizzle/Next.js counterparts)

Read: all of `src` (`src/components/ui` skimmed), Docker, Compose, Caddy, the hosted deployment, workflows, lint/test config and
THREAT-MODEL. Not read in full: README/CONTRIBUTING past the first part, `scripts/load`, most e2e specs.
Accepted decisions (THREAT-MODEL N1-N4, one replica, no dark mode yet, no paid-purchase e2e) are not findings.

Baseline before any change: typecheck, lint, format, import cycles and OpenAPI check pass; 1254 tests in 117 files pass;
`pnpm audit --prod` reports nothing. `pnpm e2e` was not run (no browser and no Docker on this machine).

---

## Master Verdict: APPROVE WITH CHANGES

The foundation is solid: locks, transactions, the audit trail, sealing and shutdown hold up, and all eight findings of the audit of
2026-12-21 are fixed. Two problems can cost an organization money or data: cancelling a performance forgets unpaid orders, and the
hosted backup deletes old dumps even when new ones fail. The other work is mostly in the scan mode (time zone, wake lock,
assistive technology) and in small copies that have drifted apart.

## Verdict by Lens

| # | Lens | Verdict | Critical | Recommendations |
|---|------|---------|----------|-----------------|
| 1 | Design Engineer | APPROVE WITH CHANGES | 0 | 1 |
| 2 | UX Engineer | APPROVE WITH CHANGES | 0 | 6 |
| 3 | Frontend Engineer | APPROVE WITH CHANGES | 0 | 4 |
| 4 | Backend Engineer | APPROVE WITH CHANGES | 1 | 8 |
| 5 | Structural Engineer | APPROVE | 0 | 1 |
| 6 | Repo Maintainer | APPROVE WITH CHANGES | 0 | 5 |
| 7 | Production Readiness | APPROVE WITH CHANGES | 1 | 4 |
| 8 | DX Engineer | APPROVE | 0 | 3 |
| 9 | Performance Engineer | APPROVE | 0 | 2 |
| 10 | Accessibility Engineer | APPROVE WITH CHANGES | 1 | 6 |

## All Critical Issues (Must Fix)

| # | Issue | Lens(es) | File(s) | Impact | Fix |
|---|-------|----------|---------|--------|-----|
| C1 | Cancelling a performance never finds orders that wait for payment: they are looked up through `ticket`, and tickets exist only after confirmation | Backend, UX, Prod | `src/modules/orders/performance-cancel.ts` | The order stays open, the buyer gets no mail and can still pay for a show that does not go on | Also find `pending_payment` orders through `order_line` |
| C2 | The backup loop deletes dumps older than 14 days even when `pg_dump` failed | Prod | `deploy/hosted/instance.yaml` | After two weeks of failing dumps no backup is left | Prune only after a successful dump |
| C3 | Leaving the scan mode needs a 1.5 s hold; a click from a screen reader or switch control can never do that | A11y | `src/components/dashboard/scan/scan-mode.tsx` | The person is locked into a full-screen overlay (WCAG 2.1.1, 2.1.2) | A click without a pointer exits at once |

## Cross-Cutting Concerns

| Concern | Flagged By | Root Cause | Unified Fix |
|---------|-----------|------------|-------------|
| Scan mode is behind the rest of the dashboard | UX, Frontend, A11y, Maintainer | Moved from a page with settings to an overlay; focus, time zone and dead code did not follow | R1-R5 together |
| Copies that drifted | Structural, Maintainer, UX | `orderLocales` 6x, upload errors 4x, UUID pattern 3x strict and 4x loose | One helper each (R6, R7, R8) |
| Unsaved work and silent results | UX, A11y | `useUnsavedGuard` and live regions are opt-in per form | R9, R10 |
| Parallel queries on one transaction | Backend, Perf, Prod | `Promise.all` in functions that take a `Reader`, which may be a transaction | Sequential where a transaction can come in (R11) |

## All Recommendations

| # | Recommendation | Lens | File(s) | Fix |
|---|---------------|------|---------|-----|
| R1 | Scan times use the zone of the device or server, not the organization's: wrong times and a hydration mismatch | Frontend, UX | `scan/format.ts`, `verdict.ts`, `scan-mode.tsx`, `scan-client.tsx`, `performance-picker.tsx` | Format in the next-intl time zone |
| R2 | The wake lock is gone after the screen was hidden once | Frontend, UX | `scan/scan-mode.tsx` | Ask again on `visibilitychange` |
| R3 | Scan mode does not take focus, leaves the page behind it reachable, and drops focus on leaving | A11y | `scan/scan-mode.tsx` | Focus in, `inert` behind, focus back |
| R4 | Group check-in error is not announced; the "hold to leave" hint never goes away | A11y, UX | `scan/scan-mode.tsx` | `role="alert"`; hide after a few seconds |
| R5 | Dead code after the move: `selectPerformance`, the fallback effect, `onOpenChange` no-op, `scan/index.ts` | Maintainer | `scan/*` | Remove |
| R6 | `[0-9a-f-]{36}` lets 36 dashes reach Postgres: 500 instead of 404 | Backend, DX | venue and seating plan pages | One strict `isUuid` in `src/core` |
| R7 | `orderLocales` is copied six times | Maintainer, Structural | event, season and role forms | One function in `src/core/locale` |
| R8 | Upload errors are mapped four times, differently: no network reads as "unexpected" in three | UX, Maintainer | image field, name card, event image, description editor | One helper |
| R9 | Name card, description, branding and language forms lose unsaved work without asking | UX | `name-card-editor.tsx`, `description-editor.tsx`, settings forms | `useUnsavedGuard` |
| R10 | Results of blocking seats and saving a note are not announced or shown | A11y, UX | `seat-blocker.tsx`, `order-actions.tsx` | `role="status"` / `role="alert"` |
| R11 | Queries run in parallel on one transaction; pg warns that 9.0 removes this | Backend, Prod | `events/events.ts`, `events/seating.ts` | Sequential |
| R12 | A mail that went out but could not be logged (`sent_unlogged`) is sent again when the job is redelivered | Backend | `mail/worker.ts` | Skip that status too |
| R13 | Scanning is limited to 60 a minute per account; several phones on one account, or letting a big group in, hit it | Backend, UX, Perf | `api/middleware.ts` | Raise the limit |
| R14 | 100 refunds that cannot be checked keep newer ones from ever being checked | Backend | `orders/refunds.ts` | Do not always start with the same ones |
| R15 | Focus ring of plain links and buttons is about 2.4:1 | A11y, Design | `globals.css` | Full `ring` colour |
| R16 | Postgres healthcheck passes on the temporary server during first start | Prod | `compose.prod.yaml` | `-h 127.0.0.1` |
| R17 | Known advisories in dev dependencies (`cross-spawn`, `minimatch`) | Prod, Maintainer | `pnpm-workspace.yaml` | Update where it fits the range |
| R18 | OpenAPI misses error codes of two staff routes | DX | `api/routes/staff.ts` | Add them |
| R19 | Invite and setup e-mail have no maximum length | Backend | `routes/staff.ts`, `routes/setup.ts` | `.max(254)` as elsewhere |
| R20 | An order without an e-mail shows an empty `mailto:` link | UX | `orders/[id]/page.tsx` | Leave the link out |
| R21 | The field width on the name card can only be set by dragging | A11y | `name-card-editor.tsx` | Keyboard way |
| R22 | Payment provider tile: `aria-label` hides whether it is active | A11y | `settings/payments-form.tsx` | Let the content name it |
| R23 | Unused exports | Maintainer | see knip | Remove |
| R24 | Small texts: missing space in an alert, `round1`, two misplaced comments, a capital in `.env.example` | Maintainer, DX | several | Correct |

---

# Lens Reports

---

## 1. Design Engineer

**Verdict**: APPROVE WITH CHANGES

**Files reviewed**: `src/app/globals.css`, all pages and components, `src/components/ui`, mail and PDF templates.

**Critical issues**: none.

**Recommendations**: R15, the focus ring of plain links and buttons falls back to `outline-ring/50`.

**Nice-to-haves**: none.

### Design System Compliance
Colours, radii and type come from tokens in `globals.css`. Raw hex appears only where tokens cannot reach: the seat plan drawing,
payment brand logos and mail. No visual fragmentation found.

### Visual State Coverage

| Component/Element | Hover | Focus | Active | Disabled | Loading | Empty | Error | Dark Mode |
|---|---|---|---|---|---|---|---|---|
| shadcn buttons and fields | OK | OK | OK | OK | OK | n/a | OK | not designed (decision) |
| Plain links, tabs, tiles | OK | R15 | OK | n/a | n/a | n/a | n/a | not designed |
| Tables and lists | OK | R15 | n/a | n/a | OK | OK | OK | not designed |
| Seat plan | OK | OK | OK | OK | OK | OK | OK | not designed |
| Scan mode | OK | R15 | OK | OK | OK | OK | R4 | not designed |

### Verdict Details
- Design Token Fidelity: PASS
- Visual State Coverage: CONCERNS (R15)
- Dark Mode Parity: PASS (deliberately not designed yet)
- Animation Quality: PASS
- Visual Consistency: PASS

---

## 2. UX Engineer

**Verdict**: APPROVE WITH CHANGES

**Files reviewed**: shop, checkout, order page, dashboard, scan, box office, settings, setup and auth flows.

**Critical issues**: none of its own; C1 leaves buyers uninformed.

**Recommendations**: R1, R2, R8, R9, R10, R20.

**Nice-to-haves**: sign-out and copying backup codes fail silently; a click on a second seat while the first is being held is dropped.

### User Journey Map

| Journey | Step | State |
|---|---|---|
| Buy | Choose seats, details, pay, tickets by mail | OK |
| Buy | Pay later, performance is cancelled meanwhile | FAIL (C1) |
| Door | Choose performance, start, scan, verdict | WARN (R1 times) |
| Door | Phone locked, picked up again | FAIL (R2, screen goes dark from then on) |
| Door | Let a group in | WARN (R13) |
| Organize | Create event, publish check, publish | OK |
| Organize | Edit name card or description, click away | FAIL (R9) |
| Organize | Upload without network | WARN (R8) |
| Organize | Cancel a performance | WARN (C1, impact count too low) |

### Interaction Consistency Check
Dialogs, confirmations and form errors follow one pattern. Deviations: the unsaved guard (R9) and result messages (R10).

### Verdict Details
- Discoverability: PASS
- Flow Completeness: CONCERNS (C1)
- Error Recovery: CONCERNS (R8, R9)
- Feedback & Status: CONCERNS (R10)
- Consistency: PASS

---

## 3. Frontend Engineer

**Verdict**: APPROVE WITH CHANGES

**Files reviewed**: `src/app`, `src/components`, `src/lib`, `src/seating`, `src/i18n`.

**Critical issues**: none.

**Recommendations**: R1, R2, R5, R7.

**Nice-to-haves**: none.

### Render Path Analysis
Server components load, client islands hold local state. The seat plan and scanner keep fast-changing values in refs or reducers, so a
decode or a pointer move does not render the page. Tiptap, the plan editor and `qr-scanner` load on demand. No needless wide renders found.

### Type Safety Assessment
Strict end to end: API types come from the OpenAPI schemas, no `any`, no `ts-ignore`. The gap is R6, a pattern that accepts more than a UUID.

### Verdict Details
- Component Architecture: PASS
- State Management: PASS
- Type Safety: PASS
- Rendering Performance: PASS
- Bundle Impact: PASS

---

## 4. Backend Engineer

**Verdict**: APPROVE WITH CHANGES

**Files reviewed**: `src/api`, `src/modules`, `src/server`, `src/db`, `src/core`.

**Critical issues**: C1.

**Recommendations**: R6, R11, R12, R13, R14, R19, and two to consider:
- Orders cancelled while unpaid keep the buyer's details; `retention.ts` clears only expired ones. A retention choice for the maintainer.
- `orderConfirmed` for an order cancelled before the mail left retries for hours and ends as `failed`.

**Nice-to-haves**: `DASHBOARD_PUBLIC_KEY`/`ORIGIN` pairing is validated only in production; `Kassaverkoop` is stored in Dutch.

### Error Path Analysis
Domain errors carry a stable code and become RFC 9457 answers in one place; unexpected ones are logged with context and answered without
detail. Lost paths: C1 (nothing reports the forgotten orders), R6 (a database cast error becomes a 500).

### Resource Lifecycle Audit

| Resource | Allocated In | Cleaned Up In | Error Path Cleanup | Risk |
|---|---|---|---|---|
| Database pool | `src/db` | shutdown | yes | low |
| Queue and worker | `src/server` | shutdown, watchdog | yes | low |
| Provider payment | `payments` | cancel, expiry, reconcile | yes, except C1 | medium |
| Seats and places | `orders/holds` | expiry, cancel | yes, except C1 | medium |
| Stored files | storage | atomic write, clean-up job | yes | low |
| Live connections | `realtime` | on close | yes | low |

### Verdict Details
- Error Handling: PASS
- Concurrency Safety: CONCERNS (R11)
- Resource Management: CONCERNS (C1)
- API Correctness: PASS
- File System Safety: PASS

---

## 5. Structural Engineer

**Verdict**: APPROVE

**Files reviewed**: import graph of `src` (348 files, no file cycles), ESLint boundaries, `scripts/check-cycles`.

**Critical issues**: none.

**Recommendations**: R7, shared rules belong in `src/core`.

**Nice-to-haves**: the tolerated module cycle auth, events, mail, orders, payments, realtime, staff is large; cut it when one of them changes anyway.

### Dependency Map
```
app, components -> lib, seating, module indexes (types)
api/routes      -> modules -> core, db
server          -> modules, db
core, seating   -> nothing outside themselves
```

### Boundary Crossing Analysis

| Crossing | From -> To | Clean? | Notes |
|---|---|---|---|
| UI to data | components -> `/api/v1` | yes | typed client |
| Routes to rules | `api/routes` -> `modules` | yes | validate, permission, call |
| Rules to UI | `core`, `modules` -> React | none | enforced by ESLint |
| Module to module | through the index | yes | cycles listed and checked |

### Verdict Details
- Dependency Direction: PASS
- Module Coupling: PASS
- Cohesion: PASS
- Layer Boundaries: PASS
- Change Propagation: PASS

---

## 6. Repo Maintainer

**Verdict**: APPROVE WITH CHANGES

**Files reviewed**: whole tree, lint config, knip output.

**Critical issues**: none.

**Recommendations**: R5, R7, R8, R23, R24.

**Nice-to-haves**: `FailedMailsAlert` repeats the server's `MAX_RESEND_AT_ONCE` (documented there).

### Convention Compliance Checklist

| Convention | Status | Notes |
|---|---|---|
| File placement | OK | |
| Naming conventions | OK | |
| Barrel exports | OK | one unused barrel (R5) |
| Import ordering | OK | |
| Type imports separated | OK | |
| Path aliases used | OK | |
| No dead code left | R5, R23 | |
| Structured logging | OK | pino everywhere |
| No lint suppressions | OK | |
| CLAUDE.md present | OK | |

### Reuse Opportunities
`orderLocales` (R7), upload errors (R8), UUID pattern (R6).

### Verdict Details
- File Organization: PASS
- Naming Consistency: PASS
- Import Hygiene: PASS
- Code Reuse: CONCERNS
- Lint Compliance: PASS

---

## 7. Production Readiness

**Verdict**: APPROVE WITH CHANGES

**Files reviewed**: Dockerfile, `compose*.yaml`, Caddyfile, `deploy/hosted`, `docker/*`, workflows, `src/server`, `src/env.ts`.

**Critical issues**: C2.

**Recommendations**: C1, R11, R16, R17.

**Nice-to-haves**: the hosted backup covers the database only; whether uploads are backed up on the host is not visible in this repo.

### Failure Mode Analysis

| Scenario | What Fails | User Impact | Recovery | Handled? |
|---|---|---|---|---|
| Database away | requests, worker | error page | reconnect, health fails | yes |
| Provider away | paying | clear error | reconcile job | yes |
| SMTP away | mail | later mail | retries, failed list | yes |
| Process killed mid-job | job | none | redelivery | yes, except R12 |
| Dump fails for weeks (hosted) | backups | none until needed | none | NO (C2) |
| First start of a self-hosted instance | app starts too early | restart | retry | partly (R16) |

### Environment Checklist

| Concern | Dev | Prod | Gap? |
|---|---|---|---|
| File paths | local folder | volume | no |
| Network | localhost | proxy, trusted hops set | no |
| Permissions | user | non-root, capabilities dropped | no |
| Config | defaults | validated at start | no |
| Build output | dev server | standalone, pinned digests | no |

### Verdict Details
- E2E Flow: PASS
- Error Recovery: PASS
- Data Integrity: CONCERNS (C1, C2)
- Environment Parity: PASS
- Observability: PASS

---

## 8. DX Engineer

**Verdict**: APPROVE

**Files reviewed**: README (first part), `.env.example`, scripts, OpenAPI, error codes.

**Critical issues**: none.

**Recommendations**: R6, R18, R24.

**Nice-to-haves**: none.

### Error Message Audit

| Error Scenario | Current Message | What Developer Needs | Suggested Message |
|---|---|---|---|
| Invalid environment | lists each variable and why | same | keep |
| Invalid API body | `invalid_request` with paths | same | keep |
| Bad id in a dashboard URL | 500 | 404 | not-found page (R6) |
| Staff routes refusing | code missing in OpenAPI | documented code | R18 |

### Developer Journey
First use: Compose, setup wizard, demo data. Daily: one `pnpm check`, as in CI. Friction: tests need Docker; without it there is no documented way.

### Verdict Details
- Error Quality: PASS
- Defaults & Config: PASS
- Keyboard Experience: PASS
- Discoverability: PASS
- Workflow Integration: PASS

---

## 9. Performance Engineer

**Verdict**: APPROVE

**Files reviewed**: queries and indexes, realtime, queue, limiters, scanner, seat plan.

**Critical issues**: none.

**Recommendations**: R11, R13.

**Nice-to-haves**: none.

### Resource Budget (measured by reading, not under load)

| Resource | Current | Concern? |
|---|---|---|
| API calls per action | 1; a group check-in is one per ticket | R13 |
| Event listeners | removed on unmount | no |
| Memory growth | limiters and live rooms are bounded and pruned | no |
| Startup | migrations, queue | no |
| Bundle | heavy parts load on demand | no |

### Hot Path Analysis
Holding a seat and scanning are the hot paths: both lock few rows in a fixed order. Dashboard figures run in parallel on the pool.

### Verdict Details
- Memory Management: PASS
- API Efficiency: PASS
- I/O Patterns: PASS
- Startup Impact: PASS
- Long-Session Stability: PASS (R2 is a scan mode defect, not a leak)

---

## 10. Accessibility Engineer

**Verdict**: APPROVE WITH CHANGES

**Files reviewed**: all interactive components, `globals.css`, `e2e/a11y`.

**Critical issues**: C3.

**Recommendations**: R3, R4, R10, R15, R21, R22.

**Nice-to-haves**: the "mail sent" state of the forgotten password form is not announced; editor toolbars have no arrow keys.

### Keyboard Navigation Walkthrough

| Step | Action | Expected Focus | Expected Announcement | Handled? |
|---|---|---|---|---|
| Shop | Tab, arrows in the seat plan | seat | seat, zone, price, state | yes |
| Dialogs | open, Escape | in the dialog, back to the button | title | yes |
| Scan mode | start | in the scan mode | "Scan mode" | NO (R3) |
| Scan mode | leave with assistive technology | start button | none | NO (C3) |
| Name card | change the field width | handle | new width | NO (R21) |
| Seat blocking | block | stays | result | NO (R10) |

### ARIA Checklist

| Element | Role | Label | States | Keyboard | Notes |
|---|---|---|---|---|---|
| Seat plan | OK | OK | OK | OK | |
| Tabs, menus, dialogs | OK | OK | OK | OK | base-ui |
| Scan verdict | OK | OK | OK | n/a | live region |
| Scan overlay | region | OK | n/a | C3, R3 | |
| Provider tile | link | R22 | hidden | OK | |

### Verdict Details
- Screen Reader Compatibility: CONCERNS
- Keyboard Navigation: CONCERNS
- Focus Management: CONCERNS
- Color Contrast: CONCERNS (R15 only)
- Motion Sensitivity: PASS
