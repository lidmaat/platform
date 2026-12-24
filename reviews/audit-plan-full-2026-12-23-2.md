# Full Spectrum Audit: Lidmaat platform, second run

**Date**: 2026-12-23
**Mode**: Repo Health, after the fixes of the first run
**Source**: branch `audit/full-2026-12-23` at `7cf0e07` (from `development` at `306592d`)
**Lenses Run**: 10/10
**Lenses Skipped**: none (the Rust/Tauri parts of the lenses were read as their Hono/Drizzle/Next.js counterparts)

The first run of the same day is `reviews/audit-plan-full-2026-12-23.md`; its numbers (C1-C3, R1-R24) are used here.

**How far this run went.** Read again: baskets and holds, checkout, confirming, payments, payment reconcile, refunds, retention, and every
code change on this branch. Read for the first time: the rest of README, CONTRIBUTING and `scripts/load`. **Not** read again: code this branch
does not touch outside those modules; for it the first run stands. The lens tables below say so where it matters.
Accepted decisions (THREAT-MODEL N1-N4, one replica, no dark mode yet, no paid-purchase e2e) are not findings.

Checks on this state: typecheck, lint, format, import cycles and OpenAPI pass; 1256 tests in 118 files pass; `pnpm build` passes;
all 22 browser tests pass (including axe). `pnpm audit`: 2 moderate, both `minimatch` in lint tooling (S2).
Not run: the containers themselves (no Docker on this machine), so the changes to Compose, the hosted backup and the restore steps are
checked by reading; the backup loop was also run with stubbed commands.

---

## Master Verdict: APPROVE

All three critical issues of the first run are fixed, and so are its recommendations except the `minimatch` part of R17 and
most of R23 (exports used only in their own file, harmless). This run fixed four more things (S3, S5, S6, S7); the restore steps that left
the worker running mattered most. What is left: a choice about personal data, a check on the host, and an advisory in lint tooling.

## Verdict by Lens

| # | Lens | First run | Now | Critical | Recommendations left |
|---|------|-----------|-----|----------|-----------------|
| 1 | Design Engineer | APPROVE WITH CHANGES | APPROVE | 0 | 0 |
| 2 | UX Engineer | APPROVE WITH CHANGES | APPROVE | 0 | 0 |
| 3 | Frontend Engineer | APPROVE WITH CHANGES | APPROVE | 0 | 0 |
| 4 | Backend Engineer | APPROVE WITH CHANGES | APPROVE | 0 | 1 |
| 5 | Structural Engineer | APPROVE | APPROVE | 0 | 0 |
| 6 | Repo Maintainer | APPROVE WITH CHANGES | APPROVE | 0 | 1 |
| 7 | Production Readiness | APPROVE WITH CHANGES | APPROVE | 0 | 2 |
| 8 | DX Engineer | APPROVE | APPROVE | 0 | 0 |
| 9 | Performance Engineer | APPROVE | APPROVE | 0 | 0 |
| 10 | Accessibility Engineer | APPROVE WITH CHANGES | APPROVE | 0 | 0 |

## All Critical Issues (Must Fix)

None open.

| # | Issue of the first run | Fix | Proof |
|---|-------|----------|---------|
| C1 | Cancelling a performance forgot unpaid orders | Found through `order_line`, cancelled first, refused when paid meanwhile | integration tests |
| C2 | Hosted backup deleted old dumps while new ones failed | Prunes only after a good dump; healthcheck added | loop run with stubs, not in a container |
| C3 | Scan mode could not be left with assistive technology | A click without a pointer leaves at once | browser test |

## Cross-Cutting Concerns

| Concern | Flagged By | Root Cause | Unified Fix |
|---------|-----------|------------|-------------|
| Buyer details of orders that were never paid | Backend, Prod | `retention.ts` clears `expired` only; since C1 more unpaid orders end as `cancelled` | S1: clear cancelled orders without a paid payment after the same 90 days |

## All Recommendations

| # | Recommendation | Lens | File(s) | Fix |
|---|---------------|------|---------|-----|
| S1 | Orders cancelled while unpaid keep name, e-mail and phone for good. A choice for the maintainer: today's comment says cancelled orders are "the books" | Backend, Prod | `src/modules/orders/retention.ts` | See above |
| S2 | `minimatch` advisory (denial of service) in lint tooling; the fix needs a major version its parent does not accept | Maintainer | `pnpm-lock.yaml` | Wait for `typescript-eslint` |
| S4 | Whether uploads of hosted instances are backed up cannot be seen in this repo; the backup service there covers the database only | Prod | `deploy/hosted/instance.yaml` | Confirm on the host, or add them |

Found and fixed in this run:

| # | Issue | Lens | Fix |
|---|-------|------|-----|
| S3 | `orderConfirmed` for an order cancelled before the mail left was retried for about three hours; after 15 minutes that also made `/health/worker` answer 503 | Backend, Prod | Ends as failed at once; test failed first |
| S5 | When signing out failed nothing was shown: on a shared computer someone stays signed in unnoticed | UX | A message, also without network |
| S6 | The restore steps stopped `app` only: the worker reconnects after `dropdb --force` and can write into a half restored database | Prod, DX | README stops and starts `worker` too |
| S7 | After asking for a password reset the form is replaced without an announcement | A11y | `role="alert"` |

---

# Lens Reports

---

## 1. Design Engineer

**Verdict**: APPROVE

**Files reviewed**: `globals.css`, `tab-nav.tsx` and all changed components.

**Critical issues**: none. **Recommendations**: none. **Nice-to-haves**: none.

### Design System Compliance
The new focus ring uses `--ring`; the changes add no colour, radius or type outside the tokens.

### Visual State Coverage

| Component/Element | Hover | Focus | Active | Disabled | Loading | Empty | Error | Dark Mode |
|---|---|---|---|---|---|---|---|---|
| Plain links, buttons, tabs | OK | OK (R15 fixed) | OK | OK | n/a | n/a | n/a | not designed (decision) |
| Scan mode | OK | OK | OK | OK | OK | OK | OK (R4 fixed) | not designed |
| Order note, seat blocking | OK | OK | OK | OK | OK | OK | OK | not designed |
| Everything else | first run | | | | | | | |

### Verdict Details
- Design Token Fidelity: PASS
- Visual State Coverage: PASS
- Dark Mode Parity: PASS (deliberately not designed yet)
- Animation Quality: PASS
- Visual Consistency: PASS

---

## 2. UX Engineer

**Verdict**: APPROVE

**Files reviewed**: scan mode, settings forms, name card, description editor, order page, seat blocking, sign-out.

**Critical issues**: none. **Recommendations**: none open; S5 is fixed.

**Nice-to-haves**: copying backup codes says nothing when the browser refuses (the codes stay on screen, and downloading works); a second seat
clicked while the first is being held is dropped.

### User Journey Map

| Journey | Step | State |
|---|---|---|
| Buy | Choose seats, details, pay, tickets by mail | OK |
| Buy | Pay later, performance is cancelled meanwhile | OK (was C1): cancelled, with a mail |
| Door | Choose performance, scan, phone locked and picked up again | OK (was R1, R2) |
| Door | Let a group in | OK (was R13) |
| Organize | Edit name card, description or settings, click away | OK (was R9): asks first |
| Organize | Upload without network | OK (was R8) |
| Account | Sign out without network | OK (S5), not tried in a browser |

### Interaction Consistency Check
The unsaved guard and result messages now follow one pattern in the forms named in R9 and R10.

### Verdict Details
- Discoverability: PASS
- Flow Completeness: PASS
- Error Recovery: PASS
- Feedback & Status: PASS
- Consistency: PASS

---

## 3. Frontend Engineer

**Verdict**: APPROVE

**Files reviewed**: every changed component, `useScanDates`, `useOverlayFocus`, `useKiosk`.

**Critical issues**: none. **Recommendations**: none. **Nice-to-haves**: none.

### Render Path Analysis
`useScanDates` is memoised on the formatter. The wake lock, focus and hint effects each clean up after themselves, including under a double mount
in development. No change adds a render to scanning or to the seat plan.

### Type Safety Assessment
Strict, no `any` and no suppressions. The UUID gap (R6) is closed: one `isUuid`.

### Verdict Details
- Component Architecture: PASS
- State Management: PASS
- Type Safety: PASS
- Rendering Performance: PASS
- Bundle Impact: PASS

---

## 4. Backend Engineer

**Verdict**: APPROVE

**Files reviewed**: `orders/holds`, `checkout`, `confirm`, `refunds`, `retention`, `performance-cancel`, `payments/payments`, `payments/reconcile`,
`mail/worker`, `events/events`, `events/seating`, changed routes.

**Critical issues**: none. **Recommendations**: S1. S3 is fixed.

**Nice-to-haves**: `DASHBOARD_PUBLIC_KEY`/`ORIGIN` pairing is validated only in production; `Kassaverkoop` is stored in Dutch.

### Error Path Analysis
- A payment that comes in for an order that ended, lost its seats, or whose performance was cancelled never gives tickets: it is flagged and staff who
  may refund get a mail.
- An unpaid order paid at the same moment as the cancelling: the order's lock decides. Either it is cancelled and the money flagged, or the
  cancelling is refused and the order is handled as a paid one.
- A refund without an answer stays reserved and is settled by the reconcile job; each now gets its turn (R14).

### Resource Lifecycle Audit

| Resource | Allocated In | Cleaned Up In | Error Path Cleanup | Risk |
|---|---|---|---|---|
| Provider payment | `payments` | cancel, expiry, reconcile | yes | low |
| Seats and places | `orders/holds` | expiry, cancel | yes (C1 fixed) | low |
| Buyer details | checkout | nightly retention | not for cancelled unpaid orders (S1) | medium |
| Others | first run | | | low |

### Verdict Details
- Error Handling: PASS
- Concurrency Safety: PASS (order first, then payment or seats; seats in a fixed order)
- Resource Management: CONCERNS (S1)
- API Correctness: PASS
- File System Safety: PASS

---

## 5. Structural Engineer

**Verdict**: APPROVE

**Files reviewed**: changed imports, `scripts/check-cycles` output.

**Critical issues**: none. **Recommendations**: none.

**Nice-to-haves**: the tolerated module cycle auth, events, mail, orders, payments, realtime, staff is still large.

### Dependency Map
```
app, components -> lib, seating, module indexes (types)
api/routes      -> modules -> core, db
core/uuid, core/locale (new shared rules) <- app, core
```

### Boundary Crossing Analysis

| Crossing | From -> To | Clean? | Notes |
|---|---|---|---|
| New shared rules | app -> `core/uuid`, `core/locale` | yes | replace copies |
| Performance cancel to orders | `performance-cancel` -> `cancelOrder` | yes | one road for cancelling |

### Verdict Details
- Dependency Direction: PASS
- Module Coupling: PASS
- Cohesion: PASS
- Layer Boundaries: PASS
- Change Propagation: PASS

---

## 6. Repo Maintainer

**Verdict**: APPROVE

**Files reviewed**: the branch diff, README, CONTRIBUTING, lint and knip output.

**Critical issues**: none. **Recommendations**: S2.

**Nice-to-haves**: `FailedMailsAlert` repeats the server's `MAX_RESEND_AT_ONCE`. Commit `38bc09f` has a type error on its own that `f9b0e18`
fixes: take the two together when bisecting.

### Convention Compliance Checklist

| Convention | Status | Notes |
|---|---|---|
| File placement, naming | OK | |
| Barrel exports | OK | unused scan barrel removed |
| Import ordering, type imports, aliases | OK | |
| No dead code left | OK | scan leftovers and unused exports removed |
| Structured logging | OK | |
| No lint suppressions | OK | |
| CLAUDE.md present | OK | |

### Reuse Opportunities
None left of the first run: R6, R7 and R8 are one helper each.

### Verdict Details
- File Organization: PASS
- Naming Consistency: PASS
- Import Hygiene: PASS
- Code Reuse: PASS
- Lint Compliance: PASS

---

## 7. Production Readiness

**Verdict**: APPROVE

**Files reviewed**: `compose.prod.yaml`, `deploy/hosted/instance.yaml`, README (backups, restoring, upgrading, secrets), `scripts/load`.

**Critical issues**: none. **Recommendations**: S1, S4. S3 and S6 are fixed.

**Nice-to-haves**: practise a restore once with the README steps on a test server.

### Failure Mode Analysis

| Scenario | What Fails | User Impact | Recovery | Handled? |
|---|---|---|---|---|
| Dump fails for weeks (hosted) | new backups | none | old ones stay, container unhealthy | yes (C2) |
| Restoring a backup | app and worker stopped | downtime | README steps | yes (S6), not tried here |
| Mail sent but not logged | log | no second mail | status `sent_unlogged` is skipped | yes (R12) |
| First start of a self-hosted instance | nothing | none | healthcheck waits for the real server | yes (R16), not tried here |
| Database, provider or SMTP away | first run | | | yes |

### Environment Checklist

| Concern | Dev | Prod | Gap? |
|---|---|---|---|
| File paths | local folder | volume | hosted uploads: S4 |
| Network, permissions, config, build output | first run | | no |

### Verdict Details
- E2E Flow: PASS
- Error Recovery: PASS
- Data Integrity: PASS
- Environment Parity: PASS
- Observability: PASS

---

## 8. DX Engineer

**Verdict**: APPROVE

**Files reviewed**: README, CONTRIBUTING, `scripts/load`, OpenAPI changes.

**Critical issues**: none. **Recommendations**: none.

**Nice-to-haves**: there is no documented way to run the tests without Docker.

### Error Message Audit

| Error Scenario | Current Message | What Developer Needs | Suggested Message |
|---|---|---|---|
| Bad id in a dashboard URL | 404 page (R6 fixed) | same | keep |
| Staff routes refusing | codes documented (R18 fixed) | same | keep |
| `PATCH` status `cancelled` | OpenAPI now says that orders stay | same | keep |

### Developer Journey
Unchanged from the first run: setup wizard and demo data first, `pnpm check` daily.

### Verdict Details
- Error Quality: PASS
- Defaults & Config: PASS
- Keyboard Experience: PASS
- Discoverability: PASS
- Workflow Integration: PASS

---

## 9. Performance Engineer

**Verdict**: APPROVE

**Files reviewed**: holds, checkout, the sequential queries of R11, scan mode effects.

**Critical issues**: none. **Recommendations**: none. **Nice-to-haves**: none.

### Resource Budget (measured by reading, not under load)

| Resource | First run | Now | Concern? |
|---|---|---|---|
| Queries for an event page | 3 at once | 3 in turn | no: a few short queries |
| Event listeners | removed on unmount | one more in scan mode, also removed | no |
| Scan limit | 60 a minute | 300 a minute per account | no |

### Hot Path Analysis
Holding a seat locks the chosen seats and their neighbours, and reads the whole hall only when a seat would be left alone. Checkout takes the
performance's lock only for a ticket type with its own maximum.

### Verdict Details
- Memory Management: PASS
- API Efficiency: PASS
- I/O Patterns: PASS
- Startup Impact: PASS
- Long-Session Stability: PASS

---

## 10. Accessibility Engineer

**Verdict**: APPROVE

**Files reviewed**: scan mode, name card, seat blocking, order note, payment tiles, forgotten password, `e2e/a11y`.

**Critical issues**: none. **Recommendations**: none open; S7 is fixed.

**Nice-to-haves**: the toolbar of the seating plan editor has no arrow keys.

### Keyboard Navigation Walkthrough

| Step | Action | Expected Focus | Expected Announcement | Handled? |
|---|---|---|---|---|
| Scan mode | start | in the scan mode, page behind it inert | "Scan mode" | yes, browser test |
| Scan mode | leave with assistive technology | start button | none | yes, browser test |
| Name card | change the field width | number field | label and value | yes |
| Seat blocking, order note | save | stays | result | yes |
| Forgotten password | send | page | "mail sent" | yes (S7), not tried with a screen reader |

### ARIA Checklist

| Element | Role | Label | States | Keyboard | Notes |
|---|---|---|---|---|---|
| Scan overlay | region | OK | n/a | OK | |
| Provider tile | button | from its content | OK | OK | R22 fixed |
| Result messages | status, alert | OK | n/a | n/a | |
| Others | first run | | | | |

### Verdict Details
- Screen Reader Compatibility: PASS (by roles and axe; no real screen reader was used)
- Keyboard Navigation: PASS
- Focus Management: PASS
- Color Contrast: PASS
- Motion Sensitivity: PASS
