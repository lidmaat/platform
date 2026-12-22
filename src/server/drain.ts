import { processState } from "./process-state";

// Finishing what is under way before the process stops. With NEXT_MANUAL_SIG_HANDLE Next.js leaves
// shutting down to us and keeps taking requests, so without this a checkout or a payment message
// running at a deploy would lose the database halfway (src/server/startup.ts closes the pool).
// The API counts its requests here; once closing, new ones get 503 (src/api/app.ts).

/** How long a shutdown waits for API requests under way. */
export const DRAIN_TIMEOUT_MS = 5_000;
/** At least this long, for pages being rendered (they are not counted, but read the database too). */
const PAGE_GRACE_MS = 1_000;
const POLL_MS = 50;

const state = processState("drain", () => ({ inFlight: 0, closing: false }));

/** True once the process is shutting down: take no new work. */
export const isClosing = () => state.closing;

/** Counts one request until the returned function is called. */
export function trackRequest(): () => void {
  state.inFlight++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    state.inFlight--;
  };
}

/** Stops new requests and waits for the ones under way, at most DRAIN_TIMEOUT_MS. Returns how many were left. */
export async function drain(): Promise<number> {
  state.closing = true;
  const started = Date.now();
  while (Date.now() - started < DRAIN_TIMEOUT_MS) {
    if (state.inFlight === 0 && Date.now() - started >= PAGE_GRACE_MS) break;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return state.inFlight;
}
