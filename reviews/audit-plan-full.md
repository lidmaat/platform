# Full Spectrum Audit: Lidmaat platform, final run (rounds 3 to 7)

**Date**: 2026-12-24
**Mode**: Repo Health, repeated until a round found nothing more to fix
**Source**: branch `audit/full-2026-12-23` up to the commit of this report (from `development` at `306592d`)
**Lenses Run**: 10/10
**Lenses Skipped**: none (the Rust/Tauri parts of the lenses were read as their Hono/Drizzle/Next.js counterparts)

Earlier runs: `audit-plan-full-2026-12-23.md` (first, C1-C3 and R1-R24) and `audit-plan-full-2026-12-23-2.md` (second, S1-S7).

**How far this run went.** One report for five rounds, because each looked in a different way:

| Round | How | Found |
|---|---|---|
| 3 | All source files, CI, Dockerfile, Compose and scripts read line by line | F1-F4, F6-F9, F14, F16 |
| 4 | Per kind of mistake: permissions, time zones, stale state, foreign keys, translations; about 68,000 made-up API requests; about 14,000 simultaneous sales, cancels, scans and refunds | F1, F5, F10-F13, F15 |
| 5 | A browser over 33 kinds of page, as administrator, in Dutch (360 and 1280 px) and English (320 px), dialogs and menus opened: console, hydration, overflow, untranslated text, focus, axe with best practices | F17 |
| 6 | Every change since the second run read again as a reviewer; stress and API tests repeated | F18, by the API test |
| 7 | The kind of mistake of F18 looked up in every route; about 45,000 made-up requests with more empty and half-filled bodies | nothing |

The split of findings over rounds 3 and 4 is approximate. Accepted decisions (THREAT-MODEL N1-N4, one replica, no dark mode yet, no
paid-purchase e2e) are not findings.

Checks on this state: typecheck, lint, format, import cycles and OpenAPI pass; 1273 tests in 119 files pass; `pnpm build` passes; all 22 browser
tests pass. The last API fuzz runs (45,000 requests) gave no 500. The last stress run gave no deadlock, no seat sold twice and no lost ticket.

**Not tested**: the containers themselves, and restoring a backup (no Docker on this machine; the backup loops ran with stubbed commands);
real payments at Stripe or Bancontact; a real screen reader; browsers other than Chromium; the dashboard as a role other than administrator in the
browser (permissions were compared by reading).

---

## Master Verdict: APPROVE

Nothing critical or recommended is open. The first two runs had missed the most serious problems found here: a hall plan that could not be saved (F2),
a buyer who got an error on a seat of an earlier cancelled order (F1) and deadlocks between staff and buyers (F3). The last round found nothing new.
That is no proof that no bug is left: what was not tested is listed above.

## Verdict by Lens

| # | Lens | Second run | Now | Critical | Recommendations left |
|---|------|-----------|-----|----------|-----------------|
| 1 | Design Engineer | APPROVE | APPROVE | 0 | 0 |
| 2 | UX Engineer | APPROVE | APPROVE | 0 | 0 |
| 3 | Frontend Engineer | APPROVE | APPROVE | 0 | 0 |
| 4 | Backend Engineer | APPROVE | APPROVE | 0 | 0 |
| 5 | Structural Engineer | APPROVE | APPROVE | 0 | 0 |
| 6 | Repo Maintainer | APPROVE | APPROVE | 0 | 0 |
| 7 | Production Readiness | APPROVE | APPROVE | 0 | 0 |
| 8 | DX Engineer | APPROVE | APPROVE | 0 | 0 |
| 9 | Performance Engineer | APPROVE | APPROVE | 0 | 0 |
| 10 | Accessibility Engineer | APPROVE | APPROVE | 0 | 0 |

## All Critical Issues (Must Fix)

None open. Found and fixed in these rounds:

| # | Issue | Lens(es) | File(s) | Impact | Fix |
|---|-------|----------|---------|--------|-----|
| F1 | Holding or selling a seat again deleted the lines of the cancelled order that had it before | Backend | `orders/holds.ts`, `orders/box-office.ts` | An error for the buyer when that order had tickets, otherwise silently lost history | Only the lines of the order that holds the seat now go |
| F2 | A table or shape placed over the top or left edge got negative coordinates | UX, Frontend | `seating/edit.ts` | The whole plan could no longer be saved | Moved back inside the plan |
| F3 | Staff and buyers locked performances and seats in different orders | Backend, Perf | `events/locks.ts`, `orders/*` | Deadlocks: a failed sale or change at busy moments | One order and one lock helper |

## Cross-Cutting Concerns

| Concern | Flagged By | Root Cause | Unified Fix |
|---------|-----------|------------|-------------|
| Seats that change hands | Backend, UX | Each path had its own locking and cleaning up | `lockSeats` and `dropHeldLines`, used everywhere (F1, F3) |
| Input that is valid but absurd | Backend, UX | Formats were checked, ranges were not | F5 and F13 refuse it with a 400 |
| Personal data of sales that never happened | Backend, Prod | Only expired orders were cleared | S1 and F4, after 90 days |

## All Recommendations

None open. Those of the second run:

| # | Recommendation | Now |
|---|---------------|-----|
| S1 | Buyer details of orders cancelled before they were paid | Cleared after 90 days, by decision of the maintainer |
| S2 | `minimatch` advisory in lint tooling | Fixed by updating `typescript-eslint`; `pnpm audit` is clean |
| S4 | Uploads of hosted instances were not backed up | In the backup loop and its healthcheck |

Found and fixed in these rounds, besides F1-F3:

| # | Issue | Lens | Fix |
|---|-------|------|-----|
| F4 | The mail log kept the address of an order whose buyer was cleared | Backend | Cleared with the buyer |
| F5 | A NUL character in a text gave a 500 | Backend | 400 `invalid_request` |
| F6 | An image added to a description during the nightly clean-up could be deleted | Backend | Checked again in the delete itself |
| F7 | One of the two dashboard settings without the other was accepted outside production | DX | Both or none, everywhere |
| F8 | At the box office a seat someone else just took stayed chosen, so every next try failed | UX | Dropped from the choice |
| F9 | Dragging the seat map and letting go outside it kept it moving; three controls had a wrong role or name | Frontend, A11y | Fixed |
| F10 | Scanner and box office opened on the matinee while people came in for the evening | UX | The performance closest to now |
| F11 | What was typed during a save counted as saved | Frontend | Five forms ask before leaving |
| F12 | The box office role saw the revenue of an event | Backend, UX | Only with `reports.view` |
| F13 | Typing year 27 stored the year 0027 | Backend, UX | 2000 to 2100 only |
| F14 | Copying backup codes failed silently | UX | A message |
| F15 | Removing a seating plan while a performance chose it gave a 500 | Backend | `seating_plan_invalid` |
| F16 | The retry link of a guest list lost its language; the resend limit existed twice | DX, Maintainer | Fixed |
| F17 | Wide tables did not scroll by keyboard in every browser; the menu was in no landmark; a heading level was skipped | A11y | Focusable tables, `nav`, `h2` |
| F18 | Changing an event or season without any field gave a 500 | Backend | Accepted, nothing changes |

---

# Lens Reports

---

## 1. Design Engineer

**Verdict**: APPROVE

**Files reviewed**: all components and `globals.css`; 33 kinds of page in the browser at 320, 360 and 1280 px.

**Critical issues**: none. **Recommendations**: none. **Nice-to-haves**: none.

### Design System Compliance
No colour, radius or type outside the tokens. The new focus ring of tables uses `--ring`.

### Visual State Coverage

| Component/Element | Hover | Focus | Active | Disabled | Loading | Empty | Error | Dark Mode |
|---|---|---|---|---|---|---|---|---|
| Links, buttons, tabs, menus | OK | OK | OK | OK | OK | n/a | n/a | not designed (decision) |
| Tables | OK | OK (F17) | n/a | n/a | OK | OK | n/a | not designed |
| Forms, dialogs | OK | OK | OK | OK | OK | n/a | OK | not designed |
| Seat maps, plan editor, scan mode | OK | OK | OK | OK | OK | OK | OK | not designed |

### Verdict Details
- Design Token Fidelity: PASS
- Visual State Coverage: PASS
- Dark Mode Parity: PASS (deliberately not designed yet)
- Animation Quality: PASS
- Visual Consistency: PASS (no page scrolls sideways, also at 320 px)

---

## 2. UX Engineer

**Verdict**: APPROVE

**Files reviewed**: every public and dashboard page and its forms.

**Critical issues**: none open; F2 is fixed. **Recommendations**: none open; F8, F10-F14 are fixed.

**Nice-to-haves**: a second seat clicked within the tens of milliseconds in which the first is being held is dropped.

### User Journey Map

| Journey | Step | State |
|---|---|---|
| Buy | Choose seats, details, pay, tickets by mail | OK |
| Buy | Choose a seat of an earlier cancelled order | OK (F1) |
| Buy | Pay after the time is over | OK: flagged, staff decide (by design) |
| Box office | Sell a seat someone else just took | OK (F8) |
| Door | Open the scanner between two performances | OK (F10) |
| Organize | Draw a hall up to its edges and save | OK (F2) |
| Organize | Keep typing during a save, then leave | OK (F11): asks first |

### Interaction Consistency Check
Saving, unsaved work, errors and dialogs follow one pattern each. In the crawl every opened dialog and menu closed with Escape and gave the focus back.

### Verdict Details
- Discoverability: PASS
- Flow Completeness: PASS
- Error Recovery: PASS
- Feedback & Status: PASS
- Consistency: PASS

---

## 3. Frontend Engineer

**Verdict**: APPROVE

**Files reviewed**: all of `src/app`, `src/components`, `src/lib`, `src/seating`.

**Critical issues**: none. **Recommendations**: none open; F9 and F11 are fixed. **Nice-to-haves**: none.

### Render Path Analysis
Timers and listeners are cleaned up on unmount. The seat map renders on pan, zoom and live updates only. The crawl showed no hydration mismatch
and no console error, apart from the browser's own line for a real 404.

### Type Safety Assessment
Strict, no `any` and no suppressions. Client types come from the generated OpenAPI file, which CI compares with the routes.

### Verdict Details
- Component Architecture: PASS
- State Management: PASS
- Type Safety: PASS
- Rendering Performance: PASS
- Bundle Impact: PASS

---

## 4. Backend Engineer

**Verdict**: APPROVE

**Files reviewed**: all of `src/api`, `src/modules`, `src/server`, `src/db`, `src/core`.

**Critical issues**: none open; F1 and F3 are fixed. **Recommendations**: none open; S1, F4-F6, F12, F13, F15 and F18 are fixed.

**Nice-to-haves**: the buyer of an anonymous sale is stored as `Kassaverkoop`, in Dutch for every organization.

### Error Path Analysis
- Database errors a user can cause have a code of their own; every other becomes a logged 500 without details, or a 503 when the database is away.
- A payment for an order that ended never gives tickets: it is flagged and staff who may refund get a mail.
- Every error code without its own text falls back to a general one in both languages.

### Resource Lifecycle Audit

| Resource | Allocated In | Cleaned Up In | Error Path Cleanup | Risk |
|---|---|---|---|---|
| Seats and places | `orders/holds` | expiry, cancel, taken over | yes (F1) | low |
| Provider payment | `payments` | cancel, expiry, reconcile | yes | low |
| Buyer details | checkout | nightly retention | yes (S1, F4) | low |
| Uploaded files | `files` | nightly clean-up | yes (F6) | low |

### Verdict Details
- Error Handling: PASS
- Concurrency Safety: PASS (stress test)
- Resource Management: PASS
- API Correctness: PASS (fuzz test)
- File System Safety: PASS

---

## 5. Structural Engineer

**Verdict**: APPROVE

**Files reviewed**: all imports, `scripts/check-cycles` output.

**Critical issues**: none. **Recommendations**: none.

**Nice-to-haves**: the tolerated module cycle auth, events, mail, orders, payments, realtime, staff is large. Splitting it is a project of its own.

### Dependency Map
```
app, components -> lib, seating, core, module indexes
api/routes      -> modules -> core, db
modules/orders  -> modules/events/locks (one lock order for both)
```

### Boundary Crossing Analysis

| Crossing | From -> To | Clean? | Notes |
|---|---|---|---|
| Locks | orders -> `events/locks` | yes | replaces own queries |
| Shared limits | component -> `core/constants` | yes | replaces a copy (F16) |
| Database from pages or API | none | yes | refused by ESLint |

### Verdict Details
- Dependency Direction: PASS
- Module Coupling: PASS (known cycle)
- Cohesion: PASS
- Layer Boundaries: PASS
- Change Propagation: PASS

---

## 6. Repo Maintainer

**Verdict**: APPROVE

**Files reviewed**: whole repository, branch diff, CI, lint and knip output.

**Critical issues**: none. **Recommendations**: none open; S2 and F16 are fixed.

**Nice-to-haves**: some exports are used only in their own file. Commit `8af7e70` has a type error on its own that `49028aa` fixes.

### Convention Compliance Checklist

| Convention | Status | Notes |
|---|---|---|
| File placement, naming | OK | |
| Barrel exports | OK | |
| Import ordering, type imports, aliases | OK | |
| No dead code left | OK | |
| Structured logging | OK | |
| No lint suppressions | OK | |
| CLAUDE.md present | OK | |
| Translations | OK | same keys and placeholders in `nl` and `en` |

### Reuse Opportunities
None left: the copies found are now `lockSeats`, `dropHeldLines`, `nearestPerformance`, `DaySchema` and `MAX_RESEND_AT_ONCE`.

### Verdict Details
- File Organization: PASS
- Naming Consistency: PASS
- Import Hygiene: PASS
- Code Reuse: PASS
- Lint Compliance: PASS

---

## 7. Production Readiness

**Verdict**: APPROVE

**Files reviewed**: Dockerfile, Compose files, `deploy/hosted`, workflows, startup, queue, health checks, README.

**Critical issues**: none. **Recommendations**: none open; S4 is fixed.

**Nice-to-haves**: practise a restore once with the README steps on a test server. Hosted instances now keep about two weeks of daily copies of
their uploads: watch the disk of a host with many images.

### Failure Mode Analysis

| Scenario | What Fails | User Impact | Recovery | Handled? |
|---|---|---|---|---|
| Copy of the database or uploads fails | new backups | none | old ones stay, container unhealthy | yes (S4) |
| Rush at the start of a sale | nothing | none | locks in one order | yes (F3) |
| Database away | requests | 503 | reconnects | yes |
| Mail server away for hours | confirmations | no tickets yet | sent again in one click | yes |
| Rolling back over migration 0042 | nothing | none | it only loosens a check | yes, by reading |

### Environment Checklist

| Concern | Dev | Prod | Gap? |
|---|---|---|---|
| File paths | local folder | volume | no |
| Network | loopback | proxy, checked at start | no |
| Permissions | own user | non-root | no |
| Config | `.env.example` | validated at start | no (F7) |
| Build output | same | image | image not built here |

### Verdict Details
- E2E Flow: PASS
- Error Recovery: PASS
- Data Integrity: PASS
- Environment Parity: PASS
- Observability: PASS

---

## 8. DX Engineer

**Verdict**: APPROVE

**Files reviewed**: README, CONTRIBUTING, scripts, `src/env.ts`, OpenAPI.

**Critical issues**: none. **Recommendations**: none open; F7 is fixed.

**Nice-to-haves**: there is no documented way to run the tests without Docker.

### Error Message Audit

| Error Scenario | Current Message | What Developer Needs | Suggested Message |
|---|---|---|---|
| One dashboard setting missing | names both settings (F7) | same | keep |
| Date out of range | `Not between 2000 and 2100`, with the field | same | keep |
| Text the database cannot hold | 400 `invalid_request` | same | keep |

### Developer Journey
Setup wizard and demo data first, `pnpm check` daily; CI runs the same.

### Verdict Details
- Error Quality: PASS
- Defaults & Config: PASS
- Keyboard Experience: PASS
- Discoverability: PASS
- Workflow Integration: PASS

---

## 9. Performance Engineer

**Verdict**: APPROVE

**Files reviewed**: holds, checkout, confirm, live updates, queue, seat map.

**Critical issues**: none open; F3 is fixed. **Recommendations**: none. **Nice-to-haves**: none.

### Resource Budget (by reading and the stress test, not a load test on production hardware)

| Resource | Second run | Now | Concern? |
|---|---|---|---|
| Queries per checkout | base | one short shared lock more | no |
| Queries per confirmation | base | one lock query more | no |
| Event listeners | removed on unmount | same | no |
| Memory per hour | bounded caches | same | no |

### Hot Path Analysis
Buyers of one performance wait for each other only when places or a ticket type with a maximum are counted; numbered seats lock only those seats and
their neighbours. Staff changes no longer block a buyer who is writing order lines.

### Verdict Details
- Memory Management: PASS
- API Efficiency: PASS
- I/O Patterns: PASS
- Startup Impact: PASS
- Long-Session Stability: PASS

---

## 10. Accessibility Engineer

**Verdict**: APPROVE

**Files reviewed**: all components; axe (WCAG 2.2 AA and best practices) on 33 kinds of page, their menus and dialogs.

**Critical issues**: none. **Recommendations**: none open; F9 and F17 are fixed.

**Nice-to-haves**: the fields on the name card are named after what they show ("Box for Name"), not after the sample text in them: axe's experimental
rule for voice control reports that. A table that fits the screen is a tab stop too.

### Keyboard Navigation Walkthrough

| Step | Action | Expected Focus | Expected Announcement | Handled? |
|---|---|---|---|---|
| Any dialog or menu | open, Escape | back on its button | title | yes, crawl |
| Wide table on a phone | Tab, arrow keys | the table | "Table" | yes (F17) |
| Basket | remove the last ticket | its heading | "Your seats" | yes |
| Scan mode | start, leave | overlay, start button | "Scan mode" | yes, browser test |

### ARIA Checklist

| Element | Role | Label | States | Keyboard | Notes |
|---|---|---|---|---|---|
| Dashboard menu | navigation | "Menu" | OK | OK | F17 |
| Tools of the plan editor | group | OK | pressed | Tab, letters | F9 |
| Quantity of a ticket | text | read with its number | n/a | n/a | F9 |
| Messages | status, alert | OK | n/a | n/a | |

### Verdict Details
- Screen Reader Compatibility: PASS (by roles and axe; no real screen reader was used)
- Keyboard Navigation: PASS
- Focus Management: PASS
- Color Contrast: PASS
- Motion Sensitivity: PASS
