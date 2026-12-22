# Fresh full audit — 2026-12-09

Scope: Next.js app, Hono API (`/api/v1`), Drizzle/Postgres, payments (Stripe, Bancontact, test provider), orders/scan/refunds,
auth/setup, uploads, realtime, Docker/compose. Done without reading earlier audit reports.
Lenses adapted from the Tauri/Rust suite: backend → Hono/Drizzle modules; structural → core/modules/server layering;
prod-readiness → compose/Dockerfile/worker/backups; security → CSRF, rate limits, webhooks, uploads, secrets.

## Baseline (HEAD 4080a29, clean tree)
- `pnpm check` (format, lint, cycles, typecheck, API export check, 112 test files / 1189 tests): all green.
- `pnpm build` (Next.js, worker bundle, standalone): green.
- `pnpm e2e` not run this round (no source change was made).

## Reviewed, no defect found
- **Payments**: start/refresh/webhook flow is idempotent; order and payment locked in one order; provider asked outside transactions;
  amount and currency verified before confirming; late or mismatched payments are flagged and refunders mailed once; Stripe webhook
  verifies the signature over the raw body, rejects wrong-mode events, stores only minimal payload; test provider is refused in production
  (env.ts check, registry, `/test` page).
- **Checkout/confirm**: price recomputed server-side, `expectedTotalCents` guard, per-type limits under performance row lock, order numbers
  gap-free in the transaction, confirmation mail queued in the same transaction.
- **Refunds**: pending refunds count against the refundable amount under the order lock; provider idempotency key = refund id.
- **Scan**: single locked UPDATE decides ok vs duplicate; device clock sanity-checked.
- **API hardening**: CSRF via Origin + Sec-Fetch-Site for cookie sessions, per-IP/per-staff limits, body-size limiter, request ids,
  no tokens in logs, proxy trust limited to configured ranges.
- **Uploads**: decoded by sharp with pixel cap and gate, metadata stripped, SVG rasterised and never served, random storage keys.
- **Setup/auth**: setup code compared in constant time or by hash, atomic single-org insert; password-reset mails rate-limited and non-enumerating.
- **Exports**: CSV formula-injection guarded.
- **Deploy**: compose drops capabilities, pins images, one app replica, backups to `./backups` only (kept as decided); worker watchdog.

## Observations (low, no action taken; for aron's judgement)
1. Per-account wrong-password limiter (10 / 15 min) lets a stranger temporarily lock out a known staff email. Accepted trade-off against
   brute force; mention in docs if not already.
2. `/realtime/demo` is open whenever `NODE_ENV !== "production"` (e.g. a staging instance run as development); in-memory only, harmless.
3. In-memory limiters/holds are per process: only valid with the documented single app replica (already enforced and documented).

## Decisions respected
`waitForStart` untouched; backups stay in `./backups`; no jsdom/testing-library; nothing committed.

## Result
Round 1: no issues requiring a fix → loop ends. No code changed.
Limits: this was a targeted review of the highest-risk paths, not a line-by-line read of all ~470 source files; UI/a11y and the
e2e suite were not re-examined this round.
