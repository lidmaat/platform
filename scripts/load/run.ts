// Load test, step 2 (scripts/load/README.md): the opening of a big sale against a running app.
//   node scripts/load/run.ts [buyers] [watchers] [ramp seconds]
// Every buyer: opens the seat page, follows the live room, reads the seat state, holds 1–4 seats side
// by side (another choice when someone was faster), and places the order. Watchers only keep the live
// room open, like people still looking. Each one has its own address (X-Forwarded-For), so the app must
// trust this machine as a proxy (TRUSTED_PROXIES=127.0.0.1/32). Plain TypeScript: Node runs it as is.
import { readFileSync } from "node:fs";

const BASE = process.env.LOAD_BASE ?? "http://localhost:3100";
const buyers = Number(process.argv[2] ?? 300);
const watchers = Number(process.argv[3] ?? 500);
const rampMs = Number(process.argv[4] ?? 10) * 1000;
const plan = JSON.parse(readFileSync(".load-plan.json", "utf8")) as {
  eventSlug: string;
  performanceSlug: string;
  seats: number;
  runs: string[][];
};
const room = `performance:${plan.eventSlug}/${plan.performanceSlug}`;

type Step = "page" | "stream" | "state" | "hold" | "checkout";
const timings: Record<Step, number[]> = { page: [], stream: [], state: [], hold: [], checkout: [] };
const outcomes = new Map<string, number>();
const count = (what: string) => outcomes.set(what, (outcomes.get(what) ?? 0) + 1);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let addressCounter = 0;
const nextAddress = () => {
  const n = ++addressCounter;
  return `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
};

// When a watcher first heard that a seat was taken, and when its buyer got the answer.
const heard = new Map<string, number>();
const answered = new Map<string, number>();

async function timed<T>(step: Step, work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await work();
  } finally {
    timings[step].push(performance.now() - start);
  }
}

/** Opens the live room; resolves once "ready" came. `stop` closes it. */
async function follow(address: string, onSeats?: (keys: string[]) => void) {
  const abort = new AbortController();
  let ready!: () => void;
  const isReady = new Promise<void>((r) => (ready = r));
  const res = await fetch(`${BASE}/api/v1/realtime/stream?room=${encodeURIComponent(room)}`, {
    headers: { "x-forwarded-for": address, accept: "text/event-stream" },
    signal: abort.signal,
  });
  if (!res.ok || !res.body) {
    count(`stream ${res.status}`);
    return { ready: Promise.resolve(), stop: () => abort.abort(), ok: false };
  }
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      const reader = res.body!.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (/^event: ready$/m.test(frame)) ready();
          const data = frame.match(/^data: (.*)$/m)?.[1];
          if (data && onSeats) {
            const message = JSON.parse(data) as { changes?: Record<string, string> };
            onSeats(Object.entries(message.changes ?? {}).flatMap(([key, status]) => (status === "available" ? [] : [key])));
          }
        }
      }
    } catch {
      // Aborted at the end.
    }
  })();
  return { ready: isReady, stop: () => abort.abort(), ok: true };
}

async function watcher(index: number, until: Promise<void>) {
  const live = await follow(
    nextAddress(),
    index === 0
      ? (keys) => {
          const now = performance.now();
          for (const k of keys) if (!heard.has(k)) heard.set(k, now);
        }
      : undefined,
  ).catch(() => null);
  if (!live?.ok) return;
  await until;
  live.stop();
}

async function buyer() {
  const address = nextAddress();
  let cookie = "";
  const headers = () => ({ "x-forwarded-for": address, origin: BASE, "content-type": "application/json", ...(cookie ? { cookie } : {}) });
  const remember = (res: Response) => {
    const set = res.headers.getSetCookie().find((c) => c.startsWith("lidmaat.cart="));
    if (set) cookie = set.split(";")[0]!;
  };

  const page = await timed("page", () =>
    fetch(`${BASE}/e/${plan.eventSlug}/${plan.performanceSlug}`, { headers: { "x-forwarded-for": address } }),
  );
  await page.arrayBuffer();
  if (!page.ok) return count(`page ${page.status}`);

  const taken = new Set<string>();
  const live = await timed("stream", async () => {
    const l = await follow(address, (keys) => keys.forEach((k) => taken.add(k)));
    await l.ready;
    return l;
  });
  try {
    const state = await timed("state", () =>
      fetch(`${BASE}/api/v1/events/${plan.eventSlug}/performances/${plan.performanceSlug}/seat-state`, { headers: headers() }),
    );
    if (!state.ok) return count(`state ${state.status}`);
    for (const key of Object.keys(((await state.json()) as { unavailable: Record<string, string> }).unavailable)) taken.add(key);

    const want = 1 + Math.floor(Math.random() * 4);
    let held = false;
    for (let attempt = 0; attempt < 5 && !held; attempt++) {
      const choice = pick(want, taken);
      if (!choice) return count("no seats left");
      let allowSingles = false;
      for (let again = 0; again < 2; again++) {
        const res = await timed("hold", () =>
          fetch(`${BASE}/api/v1/cart/seats`, {
            method: "POST",
            headers: headers(),
            body: JSON.stringify({ eventSlug: plan.eventSlug, performanceSlug: plan.performanceSlug, seatKeys: choice, allowSingles }),
          }),
        );
        remember(res);
        if (res.ok) {
          await res.arrayBuffer();
          const now = performance.now();
          for (const k of choice) answered.set(k, now);
          held = true;
          break;
        }
        const problem = (await res.json().catch(() => ({}))) as { code?: string; errors?: { path: string }[] };
        count(`hold ${res.status} ${problem.code ?? ""}`);
        if (problem.code === "single_seat") {
          allowSingles = true; // The buyer reads the advice and keeps their choice.
          continue;
        }
        if (problem.code === "seat_taken") for (const e of problem.errors ?? []) taken.add(e.path);
        else choice.forEach((k) => taken.add(k));
        break;
      }
    }
    if (!held) return count("gave up");

    const res = await timed("checkout", () =>
      fetch(`${BASE}/api/v1/checkout`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          buyer: { firstName: "Load", lastName: address, email: `load-${address}@example.com` },
          locale: "nl",
          termsAccepted: true,
          choices: [],
        }),
      }),
    );
    const body = (await res.json().catch(() => ({}))) as { status?: string; code?: string };
    count(res.ok ? `order ${body.status}` : `checkout ${res.status} ${body.code ?? ""}`);
  } finally {
    live.stop();
  }
}

/** `count` free seats side by side in a random run, as far as this buyer knows. */
function pick(count: number, taken: ReadonlySet<string>): string[] | null {
  for (let tries = 0; tries < 200; tries++) {
    const run = plan.runs[Math.floor(Math.random() * plan.runs.length)]!;
    if (run.length < count) continue;
    const start = Math.floor(Math.random() * (run.length - count + 1));
    const keys = run.slice(start, start + count);
    if (keys.every((k) => !taken.has(k))) return keys;
  }
  for (const run of plan.runs)
    for (let i = 0; i + count <= run.length; i++) {
      const keys = run.slice(i, i + count);
      if (keys.every((k) => !taken.has(k))) return keys;
    }
  return null;
}

const pct = (values: number[], p: number) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
};
const ms = (v: number) => `${Math.round(v)}`.padStart(6);

console.log(`${buyers} buyers over ${rampMs / 1000} s, ${watchers} watchers, hall of ${plan.seats} seats (${BASE})`);
let done!: () => void;
const end = new Promise<void>((r) => (done = r));
const watching = Array.from({ length: watchers }, (_, i) => watcher(i, end));
await sleep(2000); // The watchers are in before the sale opens.
const started = performance.now();
const buying = Array.from({ length: buyers }, (_, i) =>
  sleep((i / buyers) * rampMs).then(() =>
    buyer().catch((err: unknown) =>
      count(`error ${err instanceof Error ? ((err.cause as Error | undefined)?.message ?? err.message) : String(err)}`),
    ),
  ),
);
await Promise.all(buying);
const seconds = (performance.now() - started) / 1000;
await sleep(1000);
done();
await Promise.all(watching);

console.log(`\nDone in ${seconds.toFixed(1)} s\n\nstep          n    p50    p95    p99    max  (ms)`);
for (const [step, values] of Object.entries(timings))
  console.log(
    `${step.padEnd(9)} ${String(values.length).padStart(6)} ${ms(pct(values, 50))} ${ms(pct(values, 95))} ${ms(pct(values, 99))} ${ms(pct(values, 100))}`,
  );
const delays = [...answered].flatMap(([k, at]) => (heard.has(k) ? [heard.get(k)! - at] : []));
console.log(
  `live update  ${String(delays.length).padStart(6)} ${ms(pct(delays, 50))} ${ms(pct(delays, 95))} ${ms(pct(delays, 99))} ${ms(pct(delays, 100))}  (heard by a watcher, after the buyer's answer; < 0 = before)`,
);
console.log(
  `missed live  ${[...answered.keys()].filter((k) => !heard.has(k)).length} of ${answered.size} held seats never reached the watcher`,
);
console.log("\noutcomes");
for (const [what, n] of [...outcomes].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(6)}  ${what}`);
process.exit(0);
