// Fixed-window counter: at most `limit` hits per key within `windowMs`.
// In memory, so per process; enough for a single-instance app (design doc 02 §2.13).

export interface RateLimiter {
  /** True when the key is over its limit right now (does not count as a hit). */
  isBlocked(key: string): boolean;
  /** Counts one hit for the key. */
  hit(key: string): void;
  reset(key: string): void;
  /** Number of keys held in memory. */
  size(): number;
}

/** From this many keys on, the expired ones are removed (at most once per window). */
const SWEEP_SIZE = 1000;
/**
 * The most keys held at once. A flood of requests from many addresses (or many /64 networks)
 * cannot grow the map without end: beyond this, a new key pushes out the key with the fewest hits (the oldest
 * of those), and a blocked key only when every key is blocked. So a lock-out stays, and a flood of new keys
 * (or of keys with a few hits each) cannot wipe a count that is building up. It never refuses a key it does not
 * know: that would turn a flood into a lock-out of every new visitor (and of the payment provider's callbacks).
 */
export const MAX_KEYS = 10_000;

export function createRateLimiter(options: { limit: number; windowMs: number; now?: () => number }): RateLimiter {
  const now = options.now ?? Date.now;
  const windows = new Map<string, { start: number; count: number }>();
  // The keys that are not blocked, by their count (byCount[n] = the keys with n hits), each in order of the
  // time they reached it: the one to let go when full is found without walking past every key.
  const byCount = Array.from({ length: options.limit }, () => new Set<string>());
  let lastSweep = -Infinity;
  const forget = (key: string) => {
    const w = windows.get(key);
    if (w) byCount[w.count]?.delete(key);
    windows.delete(key);
  };

  const current = (key: string) => {
    const w = windows.get(key);
    if (!w || now() - w.start >= options.windowMs) return undefined;
    return w;
  };

  // Keys of finished windows would otherwise stay in memory forever. Walking the whole map for
  // every new key would make a flood of keys expensive, so once per window.
  function sweep() {
    if (windows.size < SWEEP_SIZE || now() - lastSweep < options.windowMs) return;
    lastSweep = now();
    for (const [k, v] of windows) if (now() - v.start >= options.windowMs) forget(k);
  }

  // The oldest key with the fewest hits goes; when every key is blocked, the oldest of all. At most `limit` steps.
  function evictOne() {
    let key: string | undefined;
    for (let n = 1; n < options.limit && key === undefined; n++) key = byCount[n]!.values().next().value;
    key ??= windows.keys().next().value;
    if (key !== undefined) forget(key);
  }

  return {
    isBlocked(key) {
      const w = current(key);
      return w !== undefined && w.count >= options.limit;
    },
    hit(key) {
      const w = current(key);
      if (w) {
        byCount[w.count]?.delete(key);
        w.count++;
        byCount[w.count]?.add(key);
        return;
      }
      sweep();
      // A new window goes to the end, so the map stays in order of age.
      forget(key);
      if (windows.size >= MAX_KEYS) evictOne();
      windows.set(key, { start: now(), count: 1 });
      byCount[1]?.add(key);
    },
    reset: (key) => forget(key),
    size: () => windows.size,
  };
}

// Open live streams (Server-Sent Events) per client and in total. Each stream holds a
// connection open for as long as the page is open, so they are counted, not rate-limited.

export interface StreamLimits {
  /** Streams one client IP may have open at once (several tabs, a box office behind one IP). */
  perClient: number;
  /** Streams this process keeps open at once. */
  total: number;
}

export interface StreamLimiter {
  /** Takes a place for `client`; returns how to give it back, or null when full. */
  open(client: string): (() => void) | null;
  readonly openCount: number;
}

export function createStreamLimiter(limits: StreamLimits): StreamLimiter {
  const perClient = new Map<string, number>();
  let total = 0;
  return {
    open(client) {
      const own = perClient.get(client) ?? 0;
      if (own >= limits.perClient || total >= limits.total) return null;
      perClient.set(client, own + 1);
      total++;
      let closed = false;
      return () => {
        if (closed) return;
        closed = true;
        total--;
        const left = (perClient.get(client) ?? 1) - 1;
        if (left > 0) perClient.set(client, left);
        else perClient.delete(client);
      };
    },
    get openCount() {
      return total;
    },
  };
}

// At most `max` calls of an expensive job (decoding an image) run at once; the others wait
// their turn. For the work itself, not for clients: a limit on what the process can carry.

export interface Gate {
  /**
   * Runs the job when it is its turn. With `maxWaiting`, a job that would have to wait behind that many others is not
   * queued: `run` throws `GateFullError` at once (for a request that can be tried again, not for background work).
   */
  run<T>(job: () => Promise<T>, options?: { maxWaiting?: number }): Promise<T>;
  /** Jobs waiting for their turn. */
  readonly waiting: number;
}

export class GateFullError extends Error {
  constructor() {
    super("Too many jobs waiting");
    this.name = "GateFullError";
  }
}

export function createGate(max: number): Gate {
  let running = 0;
  const waiting: (() => void)[] = [];
  // The next in line takes over the place that was freed, so `running` stays as it is.
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running--;
  };
  return {
    async run(job, options = {}) {
      if (running >= max) {
        if (options.maxWaiting !== undefined && waiting.length >= options.maxWaiting) throw new GateFullError();
        await new Promise<void>((resolve) => waiting.push(resolve));
      } else running++;
      try {
        return await job();
      } finally {
        release();
      }
    },
    get waiting() {
      return waiting.length;
    },
  };
}

// Tickets held in live baskets per client network. Each basket is capped (one order's tickets), and new baskets
// per network are rate-limited, but a basket lives for minutes: without this, one network could keep opening
// baskets until it holds a large part of the hall. In memory, like the limits above.

export interface HoldTracker {
  /** Tickets this network holds in its other live baskets (not in `token`'s). */
  heldElsewhere(network: string, token: string | null): number;
  /** What `token`'s basket holds now, and until when; 0 tickets forgets it. */
  record(network: string, token: string, tickets: number, expiresAt: Date): void;
  /** `token`'s basket stays held until `expiresAt` (an order whose payment started), in whichever network holds it. Never shortens. */
  extend(token: string, expiresAt: Date): void;
  /** Number of networks held in memory. */
  size(): number;
}

export function createHoldTracker(options: { now?: () => number } = {}): HoldTracker {
  const now = options.now ?? (() => Date.now());
  const networks = new Map<string, Map<string, { tickets: number; expiresAt: number }>>();

  /** This network's live baskets, without the ones whose time is over (and without the network when none are left). */
  function live(network: string) {
    const baskets = networks.get(network);
    if (!baskets) return undefined;
    for (const [token, b] of baskets) if (b.expiresAt <= now()) baskets.delete(token);
    if (baskets.size === 0) networks.delete(network);
    return baskets.size > 0 ? baskets : undefined;
  }

  return {
    heldElsewhere(network, token) {
      let total = 0;
      for (const [t, b] of live(network) ?? []) if (t !== token) total += b.tickets;
      return total;
    },
    record(network, token, tickets, expiresAt) {
      const baskets = live(network) ?? new Map<string, { tickets: number; expiresAt: number }>();
      if (tickets <= 0 || expiresAt.getTime() <= now()) baskets.delete(token);
      else baskets.set(token, { tickets, expiresAt: expiresAt.getTime() });
      // A network that comes back goes to the end, so the map stays in order of last use.
      networks.delete(network);
      if (baskets.size === 0) return;
      if (networks.size >= MAX_KEYS) {
        // The least recently used network that holds nothing live any more goes; else the least recently used.
        let first: string | undefined;
        for (const key of networks.keys()) {
          first ??= key;
          if (!live(key)) break;
        }
        if (networks.size >= MAX_KEYS && first !== undefined) networks.delete(first);
      }
      networks.set(network, baskets);
    },
    extend(token, expiresAt) {
      for (const baskets of networks.values()) {
        const basket = baskets.get(token);
        if (basket) basket.expiresAt = Math.max(basket.expiresAt, expiresAt.getTime());
      }
    },
    size: () => networks.size,
  };
}
