# Cleanup progress

Branch `cleanup/codebase`, started from `30765b5`. Never merge or push from here.

## Baseline (30765b5)

- 653 tracked files (488 in `src`), 65,622 lines of code (ts/tsx/js/mjs/css, without the generated `openapi-types.ts`).
- typecheck, prettier, eslint, import cycles, api check, build: green. Tests: 119 files, 1274 tests; e2e 22; all pass.

## How the checks run

`~/.cache/lidmaat-cleanup/fresh.sh` copies the staged tree to a new folder next to it and checks it there with
Node 26 (the system has Node 22), then runs the e2e tests. Needs Docker. Lanes run side by side, tests in
5 shards of 1 worker; a lane waits below 4 GB available and stops below 1.5 GB.

The number of tests moves with the number of client components: `client-messages.test.ts` makes one test per client file.
Apart from that, only the 3 tests of removed test-only functions are gone.

## Done

1. Removed 22 unused translation keys (nl + en).
2. Removed or un-exported about 180 unused exports, components, types and functions only tests used.
3. Shared the basket hook, pager, name fields, cart and order queries that existed more than once.
4. Merged small files that belong together.
5. Split the oversized files by topic: `seating/edit` (items, edit, modify), the seating editor, name card editor, `holds`/`cart`,
   `events`/`publish`, order schemas.
6. Merged the settings forms and `public-checkout`; shared the last small duplicates (upload limits, order statuses, link secrets,
   seat schema) and the helpers that integration tests repeated.
7. Last repeats: basket address schema, comma-separated settings, the "Show" button; removed the unused `ui/separator`.

## Kept on purpose

- `ticketPublicKey` (only a test uses it; meant for offline scanners), the `/test` page, `scripts/load/*`, `pino-pretty`.
- `public/brand/image.png` and `lidmaat-icon.png`: nothing in the repo names them, but they are public URLs something outside may use.
- `usage/token.ts`, `routes/tickets.ts`, `print-colors.ts`, `audit/actor.ts`: small, but a boundary or their own subject.
- Files still over 400 lines are one component or one subject; splitting them means passing state around (editor-canvas,
  seating-editor, description-editor, ticket-types, performances, order-actions, scan-mode, auth-forms, `ui/sidebar`) or cutting a
  transaction apart (orders/admin, events/seating, payments, refunds) or a route table (routes/orders, routes/events).

- Look-alikes left alone (0.07% of the tokens): the plan page and its edit page, the seat columns in admin/view and guests/hall,
  and the pickers' release call differ in what they select or say.

## Blocked

(none)

## Next step

None: two full scan passes in a row (knip, jscpd, equal bodies, one-line wrappers, unused imports, translation keys, small files)
found nothing new that is worth fixing.
