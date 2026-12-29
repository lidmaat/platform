<p align="center"><img src="docs/brand/lidmaat-logo.svg" alt="Lidmaat" width="260"></p>

Open-source, self-hostable ticketing for non-profits — theatre schools, swimming clubs,
youth groups. Seat maps with live seat selection, free and paid tickets, online payments
(Stripe: cards and Bancontact), QR scanning at the door. Later: web shop and membership administration.

> **Status:** early development. The admin (venues and seating plans, seasons, events, staff and
> roles, orders, refunds, box office), selling online (public event pages, live seat choice,
> checkout, Stripe payments, PDF tickets by mail) and scanning at the door are built. Real payments,
> PDFs and mails still have to be tested end to end, so it is not ready for real sales yet.
> Design documents (Dutch) live in the central [`lidmaat/docs`](https://github.com/lidmaat/docs) repo, folder `platform/`.

## Principles
- **One instance per organization**, with its own PostgreSQL database.
- **Self-hosting is a first-class citizen**: one compose file and you are running (see below).
- **Fixed, predictable pricing** for the hosted version — never a fee per ticket.
- **AGPL-3.0**: free to use, host and modify; share your changes when you offer it as a service.

## Self-hosting

Requirements: a server with Docker, a domain pointing to it, and an SMTP account for mail.
[`compose.prod.yaml`](compose.prod.yaml) runs Lidmaat, its background worker, PostgreSQL, Caddy (automatic HTTPS)
and a daily backup, each with a memory limit you can raise in `.env`.
It needs the `Caddyfile` and `docker/postgres-init/` next to it, so start from a clone of the
[release](https://github.com/lidmaat/platform/releases) you run. The app connects as its own database role, not as the PostgreSQL superuser.

```bash
git clone --branch vX.Y.Z https://github.com/lidmaat/platform.git lidmaat && cd lidmaat
cp .env.example .env        # fill in DOMAIN, APP_URL=https://DOMAIN, LIDMAAT_VERSION (X.Y.Z),
                            # POSTGRES_PASSWORD and LIDMAAT_DB_PASSWORD (two different ones),
                            # BETTER_AUTH_SECRET (openssl rand -base64 32), SMTP_URL, MAIL_FROM
docker compose -f compose.prod.yaml up -d
docker compose -f compose.prod.yaml logs app   # shows the one-time setup code
```

Then open `https://DOMAIN/setup` to create the organization and the first admin.

Lidmaat expects **one web process** per database: rate limits, hold trackers and live updates live
in its memory, and a session advisory lock refuses a second web process at startup. Run the
background worker as its own container (see `compose.prod.yaml`), never a second copy of the app.
Running behind your own reverse proxy instead of Caddy? Lidmaat always needs one (it serves plain
HTTP and trusts `X-Forwarded-For`): set `TRUSTED_PROXIES` to its address (production refuses to start without it) and make sure the app
port is not reachable from outside.

**Without internet** (a closed network) Lidmaat runs in full, with four things to arrange:
- **HTTPS**: a public `DOMAIN` needs the internet for its certificate, also to renew it. Use a name that ends in `.internal`
  (`DOMAIN=tickets.internal`, in the DNS of your network): Caddy then makes the certificate itself. Trust its root on the devices:
  `docker compose -f compose.prod.yaml cp caddy:/data/caddy/pki/authorities/local/root.crt .`
- **Mail**: `SMTP_URL` of a mail server in that network.
- **Updates**: `UPDATE_CHECK=off`, so it does not ask GitHub for a newer release.
- **Images**: on a machine with internet and the same kind of processor, with this folder and an `.env` that has the same `LIDMAAT_VERSION`:

  ```sh
  docker compose -f compose.prod.yaml pull
  for i in $(docker compose -f compose.prod.yaml config --images | sort -u); do docker tag "$i" "${i%@*}"; echo "${i%@*}"; done | xargs docker save -o lidmaat-images.tar
  ```

  Then on the server. A saved image does not keep its digest everywhere, so the file goes by the version alone (run
  `git checkout -- compose.prod.yaml` before you fetch the next release):

  ```sh
  docker load -i lidmaat-images.tar
  sed -i 's/@sha256:[0-9a-f]*//' compose.prod.yaml
  ```

Payments through Stripe or Bancontact need the internet; paying at the box office does not.

Security problems: see [SECURITY.md](SECURITY.md).

### Backups, restoring and upgrading

The `backup` service writes the database and the uploaded files to `./backups` once a day (and
when it starts): `lidmaat-DATE.dump` and `storage-DATE.tar.gz`, kept for `BACKUP_KEEP_DAYS` days
(default 14). `DATE` is the day and the time (UTC), such as `2026-12-25-0330`; the two with the same `DATE`
belong together. **Copy `./backups` off the server** (rsync, restic, a cloud
drive, or the optional `backup-offsite` service below): a backup on the same disk does not survive that disk.

#### Off-site backups (any S3-compatible bucket, e.g. Backblaze B2)

The optional `backup-offsite` service copies new backups from `./backups` to S3-compatible storage every
6 hours. It only copies; it never deletes or overwrites remote objects, so it works with a locked bucket.

1. In Backblaze, create a bucket with **Object Lock** on and a default retention (for example 30 days), in
   the region you want. Do not use a lifecycle rule that deletes sooner than the lock.
2. Create an **application key limited to that bucket** (read and write; no delete or bucket-management
   rights are needed).
3. Put in `.env`: `COMPOSE_PROFILES=offsite`, `OFFSITE_ENDPOINT` (`https://s3.<region>.backblazeb2.com`),
   `OFFSITE_REGION`, `OFFSITE_BUCKET`, `OFFSITE_KEY_ID`, `OFFSITE_APPLICATION_KEY` (and optionally
   `OFFSITE_PREFIX`, default `lidmaat`).
4. `docker compose -f compose.prod.yaml up -d`, then `docker compose -f compose.prod.yaml logs backup-offsite`
   must say `offsite copy done`. `docker compose -f compose.prod.yaml ps` shows it unhealthy when no copy succeeded for 25 hours.

Old remote backups disappear only when their lock has expired and a bucket lifecycle rule removes them (set
"keep only the last version, delete after N days" on the bucket). Keep `.env` apart from the backups, as described below.
To restore from the bucket, copy the files back with any S3 tool (for example
`rclone copy offsite:BUCKET/lidmaat ./backups --include 'lidmaat-DATE.dump' --include 'storage-DATE.tar.gz'`) and
follow the restore steps below.

**Keep `.env` (above all `BETTER_AUTH_SECRET`) safe too, apart from the backups.** Payment keys and
queued mails are sealed with it, and ticket QR codes are signed with it. A database restored under
another secret works, but the payment keys must be entered again, printed QR codes no longer scan and
everyone has to sign in again.

**Rotating `BETTER_AUTH_SECRET` as routine** (the secret did not leak): put the new secret in
`BETTER_AUTH_SECRET` and the old one in `BETTER_AUTH_SECRET_PREVIOUS` (comma-separated for several), then
run `docker compose -f compose.prod.yaml up -d` (`restart` does not read `.env` again). Sealed values (payment keys, mail links) and printed ticket QR codes keep working; new seals and QR
codes use the new secret. Sessions do not survive a rotation: everyone signs in again. Remove the old secret
from `BETTER_AUTH_SECRET_PREVIOUS` only after the last event whose tickets were printed under it is over.

**After a leak** (the secret was in a log, a repository, a shared screen, a lost laptop), do **not** keep the
old secret in `BETTER_AUTH_SECRET_PREVIOUS`: everything it still accepts, whoever has the secret can make too.
With the old secret and the ticket codes (from a copy of the database or a backup), someone can make QR codes
that scan as genuine tickets. So:

1. Put a new secret in `BETTER_AUTH_SECRET`, leave `BETTER_AUTH_SECRET_PREVIOUS` empty and run
   `docker compose -f compose.prod.yaml up -d` (`restart` does not read `.env` again). Everyone signs in again.
2. **Payment keys**: they can no longer be read, so the payment settings show them as empty. Make new keys at the
   provider (in Stripe: a new restricted key and a new webhook secret, and revoke the old ones), enter them under
   Settings → Payments. Do this as soon as possible: until then no one can pay online. Revoking at the provider
   matters most if a copy of the database or a backup may have leaked as well, because the old secret opens
   the keys stored there.
3. **Tickets already sent**: their QR codes no longer scan. The order page (the link in the confirmation mail
   still works) and its PDF show new QR codes. Ask the buyers of the coming events to download their tickets
   again, or send them again per order. At the door, staff can still find every ticket by name or order number
   in the scanner's manual search.
4. **Queued mails** with a one-time link (an invitation, a password reset) are not sent: ask for them again.

Restoring a backup (replace `DATE`; this overwrites what is there now). To go back to an older version of Lidmaat,
first set the old `LIDMAAT_VERSION` in `.env` and `git checkout` its tag: a newer version changes the restored database again as
soon as it starts. After losing the database, the newest dump is
a nearly empty one, made when the new stack started: take the last one from before the loss.

```bash
C="docker compose -f compose.prod.yaml"
$C stop app worker
$C exec -T postgres dropdb -U postgres --force lidmaat
$C exec -T postgres createdb -U postgres -O lidmaat lidmaat
$C exec -T postgres pg_restore -U postgres -d lidmaat --no-owner --role=lidmaat < backups/lidmaat-DATE.dump
$C run --rm --no-deps --entrypoint sh -v ./backups:/backups:ro app \
  -c "find /app/storage -mindepth 1 -delete && tar -xzf /backups/storage-DATE.tar.gz -C /app/storage"
$C up -d && $C restart caddy   # Caddy reads a changed Caddyfile only when it starts
```

Upgrading: read the release notes, then:

```bash
C="docker compose -f compose.prod.yaml"
$C restart backup && $C logs -f --since 1m backup   # wait for "backup DATE done", then Ctrl+C
git fetch --tags && git checkout vX.Y.Z             # the compose file and Caddyfile of that version
# set LIDMAAT_VERSION=X.Y.Z in .env
$C pull && $C up -d && $C restart caddy   # Caddy reads a changed Caddyfile only when it starts
```

Migrations run when the app starts and only go forward: to go back to the previous version, set the old
`LIDMAAT_VERSION` (and check out its tag), then restore the backup from before the upgrade. Images are only published per release, never as `latest`:
nothing updates by itself. The sidebar of the dashboard shows the version, and tells an administrator when a newer release exists,
with these steps (`UPDATE_CHECK=off` in `.env` stops that hourly check of GitHub).

**Upgrading from 0.1.x with your own compose file:** `compose.prod.yaml` now runs the background jobs
(mail, ticket PDFs, expiring baskets, the payment reconcile) in a separate `worker` service, and sets
`WORKER_MODE=off` on the app. Copy both together: an app with `WORKER_MODE=off` and no `worker` service sends
no mails and lets no basket expire. Keeping the old setup instead? Leave `WORKER_MODE` out (or set it to
`inline`): the app then runs the jobs itself. A `.env` made from an older `.env.example` has `WORKER_MODE=inline`:
with `compose.prod.yaml`, remove that line, or the app runs the jobs as well as the worker. An app with `WORKER_MODE=off` logs an error every
5 minutes while no worker has finished a job, and `GET /api/v1/health/worker` answers 503.

Monitoring: `GET /api/v1/health` answers 200 while the app runs and reaches the database (the
container's healthcheck uses it). `GET /api/v1/health/worker` answers 503 when the background
jobs (mail, ending baskets) have not run for 3 minutes, or when a mail has been waiting for 15
minutes (SMTP is down or refuses it; mails are retried for about three hours). Its answer also
counts the mails that gave up in the last day (`failedMailsLastDay`): send those again from the
order. Point an uptime monitor at both. The `worker` container turns unhealthy when its minutely job
has not finished for 3 minutes, and after 5 minutes it exits so Docker restarts it (a stalled worker
does not crash by itself). The `backup` container turns unhealthy
(`docker compose -f compose.prod.yaml ps`) when the last database dump or the last copy of the uploaded files is older than 25 hours. The
Caddy access log leaves out query strings and the tokens in ticket, order, invite and reset links. Error
responses carry a `requestId`; it finds the line in `docker compose -f compose.prod.yaml logs app`.

## Development

Requirements: Node.js 26, pnpm 11, Docker. With Nix: `nix develop`.

```bash
cp .env.example .env
docker compose up -d        # PostgreSQL 18 + Mailpit (http://localhost:8025)
pnpm install
pnpm db:seed                # optional: demo organization, venue, season and events (on an empty database run `pnpm db:migrate` first)
pnpm dev                    # http://localhost:3000 (migrations run automatically on every start)
```

`pnpm dev` builds the worker bundle once at startup: after changing the worker or the mail templates, restart it.

| Script | What it does |
|---|---|
| `pnpm dev` | Next.js with hot reload (background jobs included, `WORKER_MODE=inline`) |
| `pnpm dev:worker` | Background worker as a separate process (when `WORKER_MODE=off`) |
| `pnpm worker` | The built worker (`dist/worker.mjs`), as run in production when `WORKER_MODE=off` |
| `pnpm db:generate` | Create a migration from schema changes in `src/db/schema` |
| `pnpm db:migrate` | Apply migrations by hand (every start, `pnpm dev` included, applies them automatically) |
| `pnpm db:studio` | Drizzle Studio: browse the database in the browser |
| `pnpm db:seed` | Demo data (venue, season, a published and a draft event); safe to run again, refused in production. On an empty database it also creates an admin and prints the password once |
| `pnpm check` | Everything CI checks except the build: format, lint, import cycles, types, OpenAPI document, tests. Run it before a pull request |
| `pnpm lint` · `pnpm typecheck` · `pnpm test` | Checks (the integration tests start PostgreSQL in Docker; `pnpm test:unit` needs none, `pnpm test:coverage` measures coverage) |
| `pnpm api:export` | Regenerate the OpenAPI document after an API change |
| `pnpm api:check` | Fails when the OpenAPI document is out of date (a CI gate) |
| `pnpm lint:cycles` | Fails when files in `src` import each other in a circle |
| `pnpm format` · `pnpm format:check` | Format with Prettier, or only check |
| `pnpm e2e` | End-to-end tests in Chromium, after `pnpm build`: installs a new instance, builds a hall, publishes an event (Docker needed). Browsers: from `nix develop`, or `pnpm exec playwright install chromium` |
| `pnpm build` · `pnpm start` | Production build (`.next/standalone`: the server, the worker and only the files they load, as in the Docker image) and its server |

## API

Everything the pages do goes through a JSON API under `/api/v1`; it is there for your own tools too.

- **Reference**: [`docs/api/openapi.v1.json`](docs/api/openapi.v1.json) (OpenAPI 3.1), generated from the code and
  checked in CI, so it always matches this version. An instance serves the same document at `/api/v1/openapi.json`
  when `API_DOCS` allows it: `public`, `admin` (staff with the `api.docs` permission) or `off` (the default in
  production). Import it in Postman, Bruno or Insomnia, or generate a typed client (e.g. `openapi-typescript`).
- **Signing in**: staff routes use the session cookie that signing in on `/dashboard/auth/login` sets (`better-auth.session_token`,
  `__Secure-` in front on https). There are no API keys yet. A request that changes something and carries that
  cookie must send an `Origin` header of the instance itself (`APP_URL`), also from a script: otherwise
  `403 origin_not_allowed` (protection against other sites using a signed-in browser). The permission a route
  needs is in its description.
- **Public routes** (events, basket, checkout) need no sign-in. The basket lives in an httpOnly cookie; an order is
  reached through the secret token in its link (`/t/<token>`).
- **Errors** are RFC 9457 (`application/problem+json`) with a stable `code` to switch on (an enum in the document;
  each response lists the codes it can carry), a `detail` for people, `errors` per field for `invalid_request`, and a
  `requestId` that finds the server's log line (also the `X-Request-Id` header). Busy: `429` (rate limits per
  network or per staff member) or `503` with a code that says what is busy; try again later.
- **Lists** that can grow are paged: `?page=1`, and the answer has `total`, `page` and `pageSize`.
- **Not JSON**, but in the document too: the ticket PDF of an order, the guest list (CSV) and name cards (PDF) of a
  date, live updates as Server-Sent Events (`/realtime/stream?room=…`: on the event `ready`, load the state again)
  and the payment providers' webhooks.
- **Stability**: within `/api/v1`, fields and codes are only added. Removing or changing one means a new version.
  Until the first stable release (see the status above) the API can still change; the release notes say how.

## Contributing
See [CONTRIBUTING.md](CONTRIBUTING.md): how the code is laid out, the rules reviews check, and what to
run before a pull request. External contributions will require signing a CLA.

## License
[AGPL-3.0-only](LICENSE)
