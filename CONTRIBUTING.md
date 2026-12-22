# Contributing to Lidmaat

Thanks for wanting to help. Lidmaat is in early development, so open an issue before a larger change:
the design decisions live in the central docs repo, [`lidmaat/docs`](https://github.com/lidmaat/docs) (folder `platform/`, in Dutch),
and the current state in `platform/08-voortgang.md` there.

External contributions will require signing a CLA (set up before the first external pull request).

## Getting started

Follow "Development" in the [README](README.md#development): Node.js 26, pnpm 11 and Docker (or
`nix develop`), then `docker compose up -d`, `pnpm install` and `pnpm dev` (migrations run on every start).
`pnpm db:seed` adds a demo organization with events and prints an admin password once; on an empty database run
`pnpm db:migrate` before it.

## Before you open a pull request

```bash
pnpm check   # format, lint, import cycles, types, OpenAPI document, unit and integration tests
pnpm build   # catches Next.js bundling errors that the checks miss
```

Integration tests (`*.int.test.ts`) start PostgreSQL in Docker. `pnpm e2e` runs the browser tests
after a build.

### Common commands

```bash
pnpm vitest run src/core/money.test.ts   # one test file (add -t "name" for one test)
pnpm test:unit                           # unit tests only, no Docker needed
pnpm eslint src/modules/orders           # lint one folder or file
pnpm exec prettier --write path/to/file  # format one file
pnpm e2e -g "buyer"                      # browser tests whose title matches
pnpm db:generate                         # after editing src/db/schema
```

The design decisions the code refers to as "design doc NN" live in the separate
[`lidmaat/docs`](https://github.com/lidmaat/docs) repo; clone it next to this one (`../docs/platform/`) to follow those references.

## How the code is laid out

- `src/core`: pure rules, no database. `src/modules/<domain>`: rules plus database work. Neither imports
  React, Next.js or UI code (ESLint enforces it). Code outside `src/modules` imports a module through its
  `index.ts` (`@/modules/<domain>`); only `auth/session` and `organization/request` (they need Next.js) and
  `mail/worker` (the worker) are imported directly. ESLint enforces that too (`moduleEntries` in
  `eslint.config.mjs`). Modules may import each other's files where a barrel would make an import cycle.
- `src/api`: the HTTP API (Hono under `/api/v1`). Routes only validate, check permissions and call a
  module function. There are no server actions.
- `src/server`: process code (startup, queue, worker, logger). `src/lib`: browser helpers.
- `src/app` and `src/components`: pages and UI.

## Rules that reviews check

- **Commits**: [Conventional Commits](https://www.conventionalcommits.org/) in English (`feat:`, `fix:`,
  `docs:`, `chore:` …). Pull requests go against `development`.
- **Branches**: `development` collects the work (Dependabot included). A maintainer opens a PR from
  `development` into `main` and merges it with a merge commit, not a squash, so release-please sees each
  commit and the branches do not drift apart. That PR also builds the Docker image. After a release,
  merge `main` back into `development` (a PR from `main`) so the release commit is in both.
- **Language**: code, comments, commits and pull requests in English. The design documents (in the docs repo) are in Dutch.
- **Errors**: RFC 9457 problems with a stable `code` from `src/core/errors.ts`. A code a page can show
  needs a text under `errors` in both message files.
- **Text in the UI**: only through next-intl. `src/i18n/messages/nl.json` is the source; every key also
  goes into `en.json`. No language in URLs.
- **Data**: primary keys are `uuidv7()` and never appear in public URLs (use slugs or random tokens).
  Money in integer cents, times as `timestamptz`, organization-entered text as `LocalizedText`.
  One instance is one organization: no `organization_id` columns.
- **Transactions**: seats, stock and payments are decided inside a database transaction; never trust
  the client. Side effects go in the same transaction (`queueEmail(mail, tx)`, `publish(room, payload, tx)`)
  so they only happen when it commits.
- **Schema changes**: edit `src/db/schema`, run `pnpm db:generate`, read the generated SQL in `drizzle/`
  and commit it with the change.
- **API changes**: run `pnpm api:export` and commit the updated OpenAPI document.

## Security

Do not open a public issue for a security problem: see [SECURITY.md](SECURITY.md).
