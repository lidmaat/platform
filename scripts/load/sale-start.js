// Loadtest "start van de verkoop" with k6 (scripts/load/README.md): hundreds of buyers in the same minutes on one
// performance, each reading the seat state, holding seats and checking out. Not run in CI. Against a production
// build with its own database, never real data; prepare the event with scripts/load/setup.ts:
//
//   k6 run --env BASE_URL=https://loadtest.example.com scripts/load/sale-start.js
//
// The event comes from .load-plan.json (written by setup.ts; PLAN_FILE for another path), or from EVENT_SLUG,
// PERFORMANCE_SLUG and optional SEAT_KEYS (comma-separated; without them the seat keys are read from the
// performance page). TICKET_TYPE_ID is optional: without it each seat gets the event's first ticket type, the
// free one setup.ts makes, so every order is confirmed at once (tickets, PDF and mail included). A paid ticket
// type only works where the test payment provider runs (TEST_PAYMENTS, never in production): then the payment is
// started and "paid" through POST /api/v1/test-payments/<id>/paid, else it is counted as not paid.
//
// Every virtual buyer sends its own address in X-Forwarded-For, so the limits per address count per buyer: set the
// app's TRUSTED_PROXIES to the address of the machine running k6 (or of the proxy in between). Run it twice,
// with WORKER_MODE=inline and with the separate worker container, and write the results in design doc 08.

import http from "k6/http";
import { check, fail } from "k6";
import { SharedArray } from "k6/data";
import exec from "k6/execution";
import { Counter } from "k6/metrics";

const BASE = (__ENV.BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const API = `${BASE}/api/v1`;
// The event setup.ts made, unless one is named.
const PLAN = __ENV.EVENT_SLUG ? null : JSON.parse(open(__ENV.PLAN_FILE ?? "../../.load-plan.json"));
const EVENT_SLUG = __ENV.EVENT_SLUG ?? PLAN.eventSlug;
const PERFORMANCE_SLUG = __ENV.PERFORMANCE_SLUG ?? PLAN?.performanceSlug ?? fail("PERFORMANCE_SLUG is required with EVENT_SLUG");
// Optional: without it each seat gets the event's first ticket type.
const TICKET_TYPE_ID = __ENV.TICKET_TYPE_ID ?? null;
const SEATS_PER_BUYER = Number(__ENV.SEATS_PER_BUYER ?? "2");
const RAMP_MINUTES = Number(__ENV.RAMP_MINUTES ?? "2");
const BUYERS = Number(__ENV.BUYERS ?? "300");

// The start of the sale: BUYERS buyers arrive spread over RAMP_MINUTES, each once: reading the seat state, holding
// SEATS_PER_BUYER seats and checking out. A buyer who finds the hall full simply leaves.
export const options = {
  scenarios: {
    sale_start: {
      executor: "constant-arrival-rate",
      rate: BUYERS,
      timeUnit: `${RAMP_MINUTES}m`,
      duration: `${RAMP_MINUTES}m`,
      preAllocatedVUs: Math.min(BUYERS, 200),
      maxVUs: BUYERS,
    },
  },
  thresholds: {
    // Informational only (the numbers count, not a gate): p95 of the two hot writes.
    "http_req_duration{route:cart_seats}": ["p(95)<2000"],
    "http_req_duration{route:checkout}": ["p(95)<2000"],
    // Listed so the summary shows how many attempts ended each way.
    ...Object.fromEntries(
      ["order confirmed", "order paid", "hold 409 seat_taken", "hall full", "hold 429 too_many_requests", "hold 429 too_many_held"].map(
        (name) => [`outcomes{outcome:${name}}`, ["count>=0"]],
      ),
    ),
  },
};

/** How every attempt ended, by name ("order confirmed", "hold 409 seat_taken", ...): the counts in the summary. */
const outcomes = new Counter("outcomes");
const outcome = (name) => {
  outcomes.add(1, { outcome: name });
  // Anything unexpected is printed once per kind, so a refusal nobody listed is not lost in a count.
  if (!EXPECTED.has(name) && !seen.has(name)) {
    seen.add(name);
    console.warn(`outcome: ${name}`);
  }
};
const EXPECTED = new Set(["order confirmed", "order paid", "hold 409 seat_taken", "hall full"]);
const seen = new Set();

/** This buyer's own address (10.x.y.z), so the limits per address count per buyer, as in real life. */
const address = () => {
  const n = exec.scenario.iterationInTest + 1;
  return `10.${Math.floor(n / 65_536) % 256}.${Math.floor(n / 256) % 256}.${n % 256}`;
};
/** What a browser sends on the shop's pages: its address (through the proxy) and, for a change, our own origin. */
const headers = (json) => ({
  "x-forwarded-for": address(),
  ...(json ? { "content-type": "application/json", origin: BASE } : { origin: BASE }),
});

function seatKeys() {
  if (PLAN) return PLAN.runs.flat();
  if (__ENV.SEAT_KEYS)
    return __ENV.SEAT_KEYS.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  // Fallback: the public event page carries the seating plan in its payload.
  const page = http.get(`${BASE}/e/${EVENT_SLUG}/${PERFORMANCE_SLUG}`);
  const keys = new Set();
  for (const m of page.body.matchAll(/"key":"([A-Za-z0-9_-]{1,40})"/g)) keys.add(m[1]);
  if (keys.size === 0) fail("no seat keys found on the event page; pass SEAT_KEYS");
  return [...keys];
}

const ALL_SEATS = new SharedArray("seats", () => seatKeys().map((key) => ({ key })));

export default function saleStart() {
  const jar = http.cookieJar();
  jar.set(`${BASE}/`, "dummy", { path: "/" }); // make sure the jar exists before the first request

  // 1. The buyer looks at the seats that are not free.
  const state = http.get(`${API}/events/${EVENT_SLUG}/performances/${PERFORMANCE_SLUG}/seat-state`, {
    headers: { "x-forwarded-for": address() },
    tags: { route: "seat_state" },
  });
  if (state.status !== 200) return outcome(`seat-state ${state.status} ${problemCode(state)}`);
  const unavailable = new Set(Object.keys(JSON.parse(state.body).unavailable ?? {}));

  // 2. Pick this buyer's seats: a random slice of the free ones (every buyer a different part of the hall).
  const free = ALL_SEATS.filter((s) => !unavailable.has(s.key));
  if (free.length < SEATS_PER_BUYER) return outcome("hall full");
  const start = Math.floor(Math.random() * (free.length - SEATS_PER_BUYER + 1));
  const seatKeys = free.slice(start, start + SEATS_PER_BUYER).map((s) => s.key);

  // 3. Hold them (sets the basket cookie on this VU's jar).
  const hold = http.post(
    `${API}/cart/seats`,
    JSON.stringify({ eventSlug: EVENT_SLUG, performanceSlug: PERFORMANCE_SLUG, seatKeys, allowSingles: true }),
    { headers: headers(true), tags: { route: "cart_seats" }, jar },
  );
  // seat_taken (409) is expected under load: another buyer was faster.
  if (hold.status !== 200) return outcome(`hold ${hold.status} ${problemCode(hold)}`);

  // 4. Check out.
  const checkout = http.post(
    `${API}/checkout`,
    JSON.stringify({
      buyer: { firstName: "Load", lastName: `Test${__VU}`, email: `loadtest-${__VU}@example.com`, phone: null },
      locale: "nl",
      termsAccepted: true,
      // Without a ticket type each seat gets the event's first one.
      choices: TICKET_TYPE_ID
        ? seatKeys.map((seatKey) => ({ eventSlug: EVENT_SLUG, performanceSlug: PERFORMANCE_SLUG, seatKey, ticketTypeId: TICKET_TYPE_ID }))
        : [],
    }),
    { headers: headers(true), tags: { route: "checkout" }, jar },
  );
  if (checkout.status !== 200) return outcome(`checkout ${checkout.status} ${problemCode(checkout)}`);
  const { token, status } = JSON.parse(checkout.body);
  if (status === "confirmed") return outcome("order confirmed");

  // 5. A paid order: start the payment and "pay" it through the test provider, where it runs.
  const pay = http.post(`${API}/orders/${token}/payments`, null, { headers: headers(false), tags: { route: "start_payment" }, jar });
  if (pay.status !== 200) return outcome(`payment ${pay.status} ${problemCode(pay)}`);
  const testId = JSON.parse(pay.body).checkoutUrl?.match(/\/pay\/test\/(.+)$/)?.[1];
  if (!testId) return outcome("payment started, not paid (no test provider)");
  const done = http.post(`${API}/test-payments/${testId}/paid`, null, { headers: headers(false), tags: { route: "test_pay" }, jar });
  check(done, { "test payment 200": (r) => r.status === 200 });
  outcome(done.status === 200 ? "order paid" : `test payment ${done.status}`);
}

/** The problem's code (RFC 9457) of a refused request, or "" when the body has none. */
function problemCode(res) {
  try {
    return JSON.parse(res.body).code ?? "";
  } catch {
    return "";
  }
}
