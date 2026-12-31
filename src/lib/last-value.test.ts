import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLastValueQueue, PAUSE_MS } from "./last-value";

describe("createLastValueQueue", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A server whose answers come when the test says so. */
  function setUp() {
    const sent: [string, number][] = [];
    const answers: ((ok: boolean) => void)[] = [];
    let unsent: ReadonlyMap<string, number> = new Map();
    const queue = createLastValueQueue((next) => (unsent = next));
    const send = (key: string, value: number) => {
      sent.push([key, value]);
      return new Promise<boolean>((resolve) => answers.push(resolve));
    };
    return {
      sent,
      set: (key: string, value: number) => queue.set(key, value, send),
      unsent: () => Object.fromEntries(unsent),
      answer: async (ok = true) => {
        answers.shift()!(ok);
        await vi.advanceTimersByTimeAsync(0);
      },
      pause: () => vi.advanceTimersByTimeAsync(PAUSE_MS),
    };
  }

  it("sends only the last of quick changes, after a pause", async () => {
    const q = setUp();
    for (const n of [1, 2, 3]) q.set("a", n);
    expect(q.sent).toEqual([]);
    expect(q.unsent()).toEqual({ a: 3 });
    await q.pause();
    expect(q.sent).toEqual([["a", 3]]);
    await q.answer();
    expect(q.unsent()).toEqual({});
  });

  it("does not lose what changes while an answer is awaited, and never sends two at once", async () => {
    const q = setUp();
    q.set("a", 3);
    await q.pause();
    q.set("a", 5);
    q.set("b", 1);
    await q.pause();
    expect(q.sent).toEqual([["a", 3]]);
    await q.answer();
    expect(q.unsent()).toEqual({ a: 5, b: 1 });
    expect(q.sent.at(-1)).toEqual(["a", 5]);
    await q.answer();
    expect(q.sent.at(-1)).toEqual(["b", 1]);
    await q.answer();
    expect(q.unsent()).toEqual({});
  });

  it("waits for the pause again when the change is just made as the answer comes", async () => {
    const q = setUp();
    q.set("a", 3);
    await q.pause();
    q.set("a", 4);
    await q.answer();
    expect(q.sent).toHaveLength(1);
    await q.pause();
    expect(q.sent.at(-1)).toEqual(["a", 4]);
  });

  it("lets go of everything when one is refused", async () => {
    const q = setUp();
    q.set("a", 3);
    q.set("b", 1);
    await q.pause();
    await q.answer(false);
    expect(q.unsent()).toEqual({});
    expect(q.sent).toHaveLength(1);
  });
});
