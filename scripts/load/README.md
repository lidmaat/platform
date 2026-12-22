# Load test: the opening of a big sale

Many buyers arrive at once on one performance with a big hall. Each one reads the seat state, holds
seats side by side and places the order. The tickets are free, so each order is confirmed at once,
with its tickets, PDF and mail. Not part of CI.

Run it against a **production build with its own database**, never against real data. The test payment
provider is refused in production (`TEST_PAYMENTS`), so paying online is not part of this test. Every
simulated buyer sends its own address in `X-Forwarded-For`, so the limits per address count per buyer:
the app must trust the machine that runs the test as a proxy (`TRUSTED_PROXIES`).

## 1. A database and an event

```bash
docker compose up -d
docker compose exec -T postgres psql -U lidmaat -c "create database lidmaat_load"
export DATABASE_URL=postgres://lidmaat:lidmaat@localhost:5433/lidmaat_load
export BETTER_AUTH_SECRET=$(openssl rand -base64 32)
pnpm db:migrate
pnpm exec tsx scripts/load/setup.ts 40 30   # a new event: 40 rows of 30 seats, on sale now, one free ticket type
```

`setup.ts` refuses a database whose name does not contain `load`. It writes the event and its rows to
`.load-plan.json` (git-ignored). Run it again for a fresh hall.

## 2. The app

```bash
pnpm build
NODE_ENV=production APP_URL=http://localhost:3100 TRUSTED_PROXIES=127.0.0.1/32,::1/128 \
  SMTP_URL=smtp://localhost:1025 MAIL_FROM="Load <load@example.com>" PORT=3100 pnpm start &
```

With the environment of step 1 still set. Mails go to Mailpit (`docker compose`).

## 3. The test

Two tools; both read `.load-plan.json`.

**k6** (`sale-start.js`, `pnpm load:sale`): buyers arrive spread over a few minutes, each once.

```bash
k6 run --env BASE_URL=http://localhost:3100 --env BUYERS=600 --env RAMP_MINUTES=2 scripts/load/sale-start.js
```

Other settings: `SEATS_PER_BUYER` (2), `TICKET_TYPE_ID` (default: the event's first ticket type), or another
event with `EVENT_SLUG`, `PERFORMANCE_SLUG` and optionally `SEAT_KEYS` in place of the plan file. The summary
gives p95 per step (`route:cart_seats`, `route:checkout`) and how each buyer ended (`outcomes`): order
confirmed, seat taken, hall full, or a limit (`429`). An outcome nobody expected is also printed once.

**run.ts** (plain Node): buyers who also follow the live room, as the seat page does, plus watchers who only
keep it open. It reports how long a held seat took to reach a watcher.

```bash
node scripts/load/run.ts 500 1000 10        # 500 buyers within 10 s, 1000 watchers
```

The report gives the time per step (from the buyer's side, so it includes waiting for the server) and how
every attempt ended.

## 4. Afterwards

No seat sold twice:

```sql
select count(*) from (select performance_id, seat_id from ticket
  where status = 'valid' and seat_id is not null group by 1, 2 having count(*) > 1) x;  -- 0
```

Record p50 and p95 of holding and checking out, the counts of `409` (`seat_taken`, expected), `429` and `503`
(`pdf_busy`), the memory of the app (`docker stats`) and the backlog of the mail queue. Write the results in
`design doc 08`.

On the same machine the test itself takes CPU too. For numbers that count, run the app on its own server
(as with `compose.prod.yaml`, with its own `lidmaat_load` database). Point `BASE_URL` or `LOAD_BASE` at it.
Behind Caddy every buyer would get the test machine's address, because Caddy drops what the client sent. For the
test only, let Caddy trust the test machine: a global block `{ servers { trusted_proxies static <its address> } }`
at the top of the Caddyfile. The app already trusts Caddy. Without Caddy in front, set the app's
`TRUSTED_PROXIES` to the test machine's address instead. Run it twice: with
`WORKER_MODE=inline` and with the separate `worker` service. The difference decides the production setup.
