import { describe, expect, it } from "vitest";
import { createGate, createHoldTracker, createRateLimiter, createStreamLimiter, GateFullError, MAX_KEYS } from "./throttle";

describe("createRateLimiter", () => {
  const setup = () => {
    let time = 0;
    const limiter = createRateLimiter({ limit: 3, windowMs: 1000, now: () => time });
    return { limiter, advance: (ms: number) => (time += ms) };
  };

  it("blocks after the limit within the window", () => {
    const { limiter } = setup();
    limiter.hit("a");
    limiter.hit("a");
    expect(limiter.isBlocked("a")).toBe(false);
    limiter.hit("a");
    expect(limiter.isBlocked("a")).toBe(true);
  });

  it("keeps keys apart", () => {
    const { limiter } = setup();
    for (let i = 0; i < 3; i++) limiter.hit("a");
    expect(limiter.isBlocked("b")).toBe(false);
  });

  it("starts over after the window", () => {
    const { limiter, advance } = setup();
    for (let i = 0; i < 3; i++) limiter.hit("a");
    advance(1000);
    expect(limiter.isBlocked("a")).toBe(false);
  });

  it("can be reset", () => {
    const { limiter } = setup();
    for (let i = 0; i < 3; i++) limiter.hit("a");
    limiter.reset("a");
    expect(limiter.isBlocked("a")).toBe(false);
  });

  it("forgets expired keys once there are many", () => {
    const { limiter, advance } = setup();
    for (let i = 0; i < 1000; i++) limiter.hit(`old-${i}`);
    advance(1000);
    limiter.hit("new");
    expect(limiter.size()).toBe(1);
  });

  it("sweeps at most once per window, however many new keys come", () => {
    const { limiter, advance } = setup();
    for (let i = 0; i < 1000; i++) limiter.hit(`old-${i}`);
    advance(1000);
    limiter.hit("first");
    // The sweep just happened: keys that expire from now on stay until the next window.
    advance(500);
    for (let i = 0; i < 1000; i++) limiter.hit(`mid-${i}`);
    advance(500);
    limiter.hit("second");
    // Only "first" (a window old) went; the 1,000 newer keys and "second" stay.
    expect(limiter.size()).toBe(1001);
    advance(1000);
    limiter.hit("third");
    expect(limiter.size()).toBe(1);
  });

  describe("when full", () => {
    it("takes a new key by letting the oldest one go that is not blocked, and keeps lock-outs", () => {
      const { limiter } = setup();
      // k-0 is locked out (limit 3), the rest are not.
      for (let n = 0; n < 3; n++) limiter.hit("k-0");
      for (let i = 1; i < MAX_KEYS; i++) limiter.hit(`k-${i}`);
      expect(limiter.size()).toBe(MAX_KEYS);
      expect(limiter.isBlocked("stranger")).toBe(false);
      limiter.hit("stranger");
      expect(limiter.size()).toBe(MAX_KEYS);
      // The stranger counts; the lock-out stays; the oldest unblocked key (k-1) went.
      limiter.hit("stranger");
      limiter.hit("stranger");
      expect(limiter.isBlocked("stranger")).toBe(true);
      expect(limiter.isBlocked("k-0")).toBe(true);
      limiter.hit("k-1");
      expect(limiter.isBlocked("k-1")).toBe(false);
    });

    it("lets keys with one hit go before a key that is counting, so a flood cannot reset it", () => {
      const { limiter } = setup();
      // k-0 is one hit from its limit (3): a guess count someone would like to wipe.
      for (let n = 0; n < 2; n++) limiter.hit("k-0");
      for (let i = 0; i < MAX_KEYS * 2; i++) limiter.hit(`stranger-${i}`);
      expect(limiter.size()).toBe(MAX_KEYS);
      limiter.hit("k-0");
      expect(limiter.isBlocked("k-0")).toBe(true);
    });

    it("lets the key with the fewest hits go first, so a flood of two-hit keys cannot reset a count near its limit", () => {
      const limiter = createRateLimiter({ limit: 5, windowMs: 1000, now: () => 0 });
      for (let n = 0; n < 4; n++) limiter.hit("victim");
      for (let i = 0; i < MAX_KEYS * 2; i++) {
        limiter.hit(`stranger-${i}`);
        limiter.hit(`stranger-${i}`);
      }
      expect(limiter.size()).toBe(MAX_KEYS);
      limiter.hit("victim");
      expect(limiter.isBlocked("victim")).toBe(true);
    });

    it("lets the oldest go when every key is locked out", () => {
      const { limiter } = setup();
      for (let i = 0; i < MAX_KEYS; i++) for (let n = 0; n < 3; n++) limiter.hit(`k-${i}`);
      limiter.hit("stranger");
      expect(limiter.size()).toBe(MAX_KEYS);
      expect(limiter.isBlocked("k-0")).toBe(false);
      expect(limiter.isBlocked("k-1")).toBe(true);
    });

    it("finds the one unblocked key behind every blocked one, also for a flood of new keys", () => {
      const { limiter } = setup();
      for (let i = 0; i < MAX_KEYS - 1; i++) for (let n = 0; n < 3; n++) limiter.hit(`k-${i}`);
      limiter.hit("newest");
      // Each stranger takes the place of the one before it: the unblocked key, never a lock-out.
      for (let i = 0; i < MAX_KEYS; i++) limiter.hit(`stranger-${i}`);
      expect(limiter.size()).toBe(MAX_KEYS);
      expect(limiter.isBlocked("k-0")).toBe(true);
      expect(limiter.isBlocked(`k-${MAX_KEYS - 2}`)).toBe(true);
      limiter.hit("newest");
      limiter.hit("newest");
      // "newest" was let go, so these two hits started a new window: not blocked yet.
      expect(limiter.isBlocked("newest")).toBe(false);
    });

    it("takes new keys again when the old ones have expired", () => {
      const { limiter, advance } = setup();
      for (let i = 0; i < MAX_KEYS; i++) limiter.hit(`k-${i}`);
      advance(1000);
      expect(limiter.isBlocked("stranger")).toBe(false);
      limiter.hit("stranger");
      expect(limiter.size()).toBe(1);
    });
  });
});

describe("createGate", () => {
  it("runs at most max jobs at once, and all of them in the end", async () => {
    const gate = createGate(2);
    let running = 0;
    let peak = 0;
    const job = async (n: number) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return n;
    };
    const results = await Promise.all(Array.from({ length: 7 }, (_, i) => gate.run(() => job(i))));
    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(peak).toBe(2);
  });

  it("frees the place when a job fails", async () => {
    const gate = createGate(1);
    await expect(gate.run(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    await expect(gate.run(async () => "after")).resolves.toBe("after");
  });
});

describe("createStreamLimiter", () => {
  it("limits the streams per client", () => {
    const limiter = createStreamLimiter({ perClient: 2, total: 10 });
    const first = limiter.open("a");
    expect(limiter.open("a")).not.toBeNull();
    expect(limiter.open("a")).toBeNull();
    expect(limiter.open("b")).not.toBeNull();
    first!();
    expect(limiter.open("a")).not.toBeNull();
  });

  it("limits the streams in total", () => {
    const limiter = createStreamLimiter({ perClient: 5, total: 2 });
    const close = limiter.open("a")!;
    limiter.open("b");
    expect(limiter.open("c")).toBeNull();
    close();
    expect(limiter.open("c")).not.toBeNull();
  });

  it("gives a place back only once", () => {
    const limiter = createStreamLimiter({ perClient: 1, total: 5 });
    const close = limiter.open("a")!;
    limiter.open("b");
    close();
    close();
    expect(limiter.openCount).toBe(1);
  });
});

describe("createHoldTracker", () => {
  it("counts the tickets of a network's other live baskets, and forgets those whose time is over", () => {
    let now = 0;
    const tracker = createHoldTracker({ now: () => now });
    tracker.record("net", "a", 4, new Date(1000));
    tracker.record("net", "b", 3, new Date(2000));
    tracker.record("other", "c", 9, new Date(2000));
    expect(tracker.heldElsewhere("net", null)).toBe(7);
    expect(tracker.heldElsewhere("net", "a")).toBe(3);
    now = 1500;
    expect(tracker.heldElsewhere("net", null)).toBe(3);
    tracker.record("net", "b", 0, new Date(2000));
    expect(tracker.heldElsewhere("net", null)).toBe(0);
    expect(tracker.size()).toBe(1);
  });

  it("extends a basket's deadline in whichever network holds it, never shortening it", () => {
    let now = 0;
    const tracker = createHoldTracker({ now: () => now });
    tracker.record("net", "a", 4, new Date(1000));
    tracker.extend("a", new Date(5000));
    tracker.extend("a", new Date(2000));
    tracker.extend("unknown-token", new Date(9000));
    now = 3000;
    expect(tracker.heldElsewhere("net", null)).toBe(4);
    expect(tracker.heldElsewhere("other", null)).toBe(0);
    now = 5000;
    expect(tracker.heldElsewhere("net", null)).toBe(0);
  });

  it("keeps at most MAX_KEYS networks, dropping the least recently used", () => {
    const tracker = createHoldTracker({ now: () => 0 });
    for (let i = 0; i <= MAX_KEYS; i++) tracker.record(`n${i}`, "t", 1, new Date(1000));
    expect(tracker.size()).toBe(MAX_KEYS);
    expect(tracker.heldElsewhere("n0", null)).toBe(0);
    expect(tracker.heldElsewhere(`n${MAX_KEYS}`, null)).toBe(1);
  });
});

describe("createGate with maxWaiting", () => {
  it("refuses a job that would wait behind too many, and queues one with room", async () => {
    const gate = createGate(1);
    let release!: () => void;
    const first = gate.run(() => new Promise<void>((resolve) => (release = resolve)));
    const second = gate.run(async () => "second", { maxWaiting: 1 });
    expect(gate.waiting).toBe(1);
    await expect(gate.run(async () => "third", { maxWaiting: 1 })).rejects.toBeInstanceOf(GateFullError);
    // Background work waits regardless.
    const background = gate.run(async () => "background");
    expect(gate.waiting).toBe(2);
    release();
    await first;
    expect(await second).toBe("second");
    expect(await background).toBe("background");
    expect(gate.waiting).toBe(0);
  });
});
