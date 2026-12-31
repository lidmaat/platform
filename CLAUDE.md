@AGENTS.md

# Lidmaat

Open-source ticketing platform for non-profits. Design decisions (Dutch) live in the central docs repo
`lidmaat/docs`, folder `platform/` (checked out next to this repo as `../docs/platform/`); "design doc NN" in code and here means
`platform/NN-*.md` there. Read `platform/README.md` and `platform/08-voortgang.md` (current status) before larger changes.
`docs/api/` (generated OpenAPI) and `docs/brand/` stay in this repo.

## Rules
- Talk to the maintainer in Dutch. Code, comments, commits, issues and PRs in English.
- Conventional Commits. `development` collects the work (CONTRIBUTING.md); one maintainer, repo not public yet:
  no branches or PRs unless asked. Never commit, push or open a PR yourself; end with a proposed commit
  message. Once the repo moves to the `lidmaat` GitHub organization and goes public: a branch per change and
  a PR against `development` (design doc 07 §2).
- API: Hono under `/api/v1` (design doc 02 §2.20). No server actions. Logic lives in plain functions;
  routes only validate, check permissions and call them. Errors as RFC 9457 with a stable `code`.
- Primary keys are `uuidv7()`; never put them in public URLs (use slugs or random tokens).
- Single-tenant: one instance = one organization = one database. No `organization_id` columns.
- Domain logic lives in `src/core` (pure rules) and `src/modules/<domain>` (rules + database work). Neither may
  import React, Next.js or UI code (enforced by ESLint; `src/modules/auth` and `organization/request.ts` are the
  exceptions for pages). Process code (startup, queue, worker, logger) is in `src/server`, browser helpers in `src/lib`.
- Seats, stock and payments are decided inside a database transaction; never trust the client.
- Side effects of a change go in its transaction: `publish(room, payload, tx)` for live updates,
  `queueEmail(mail, tx)` for mail. Both then happen only when it commits.
- UI text only via next-intl (`src/i18n/messages/nl.json` is the source; add every key to `en.json` too).
  No language in URLs.
- Money in integer cents. Times as `timestamptz`. Organization-entered text as `LocalizedText` jsonb.
- Schema change: edit `src/db/schema`, run `pnpm db:generate`, review and commit the SQL in `drizzle/`.
- Dev machine is NixOS + fish: no global node; use `nix develop` or `nix-shell -p nodejs_26 pnpm`.
- Before finishing: `pnpm check` (format, lint, import cycles, types, OpenAPI, tests; as in CI) and `pnpm build`.
