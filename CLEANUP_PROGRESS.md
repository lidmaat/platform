# Cleanup progress

Branch `cleanup/codebase`, started from `30765b5`. Never merge or push from here.

## Baseline (30765b5)

- 653 tracked files (488 in `src`), 65,622 lines of code (ts/tsx/js/mjs/css, without the generated `openapi-types.ts`).
- typecheck, prettier, eslint, import cycles, api check, build: green. Tests: 119 files, 1274 tests, all pass.

## How the checks run

`~/.cache/lidmaat-cleanup/seq.sh` copies the staged tree to `~/.cache/lidmaat-cleanup/snap` and checks it there with
Node 26 (the system has Node 22). Needs Docker for the integration and e2e tests. Lanes run side by side, tests in
3 shards of 1 worker; a lane waits below 4 GB available and stops below 1.5 GB.

## Done

1. Removed 22 unused translation keys (nl + en).

## To do

- Unused exports (knip), functions only tests use, duplicate code, small files that belong together, files over 400 lines.

## Blocked / kept on purpose

(none yet)

## Next step

Prune unused exports.
