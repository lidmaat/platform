import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./logger", () => ({ logger: { info: vi.fn(), error: vi.fn(), fatal: vi.fn() } }));

// The module keeps its "closing" flag in the process state (src/server/process-state.ts), so
// every test clears that and loads a fresh copy. Process listeners and exit are
// intercepted: nothing touches the test runner's own process.
let handlers: Map<string, (arg?: unknown) => void>;
let exit: ReturnType<typeof vi.spyOn>;

async function load() {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("lidmaat.process-state")];
  vi.resetModules();
  return import("./process");
}

beforeEach(() => {
  handlers = new Map();
  const capture = ((event: string, fn: (arg?: unknown) => void) => {
    handlers.set(event, fn);
    return process;
  }) as never;
  vi.spyOn(process, "on").mockImplementation(capture);
  vi.spyOn(process, "once").mockImplementation(capture);
  exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("shutdown", () => {
  it("runs the cleanup once, however often it is triggered", async () => {
    const { onShutdown, shutdown } = await load();
    const cleanup = vi.fn(async () => {});
    onShutdown(cleanup);

    await Promise.all([shutdown("SIGTERM"), shutdown("SIGINT")]);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("listens for SIGINT and SIGTERM", async () => {
    const { onShutdown } = await load();
    onShutdown(async () => {});
    expect([...handlers.keys()]).toEqual(expect.arrayContaining(["SIGINT", "SIGTERM"]));
  });

  it("exits with 1 when the cleanup fails", async () => {
    const { onShutdown, shutdown } = await load();
    onShutdown(async () => {
      throw new Error("pool already closed");
    });
    await shutdown("SIGTERM");
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("exits with 1 when the cleanup hangs", async () => {
    vi.useFakeTimers();
    try {
      const { onShutdown, shutdown, SHUTDOWN_TIMEOUT_MS } = await load();
      onShutdown(() => new Promise(() => {}));
      void shutdown("SIGTERM");
      await vi.advanceTimersByTimeAsync(SHUTDOWN_TIMEOUT_MS);
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("registerProcessHandlers", () => {
  it("shuts down with exit code 1 on an uncaught exception", async () => {
    const { onShutdown, registerProcessHandlers } = await load();
    const cleanup = vi.fn(async () => {});
    onShutdown(cleanup);
    registerProcessHandlers();

    handlers.get("uncaughtException")?.(new Error("boom"));
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("only logs an unhandled rejection", async () => {
    const { registerProcessHandlers } = await load();
    registerProcessHandlers();
    handlers.get("unhandledRejection")?.(new Error("oops"));
    expect(exit).not.toHaveBeenCalled();
  });
});

describe("processState", () => {
  it("makes the value once per name, also for a second copy of the module", async () => {
    const init = vi.fn(() => ({ count: 0 }));
    // A copy loaded now: the tests above wipe the shared store and load their own copies.
    vi.resetModules();
    const { processState } = await import("./process-state");
    const first = processState("test.counter", init);
    first.count++;
    vi.resetModules();
    // Like the second bundle: a fresh copy of the module finds the same value.
    const again = (await import("./process-state")).processState("test.counter", init);
    expect(again).toBe(first);
    expect(again.count).toBe(1);
    expect(init).toHaveBeenCalledTimes(1);
    expect(processState("test.other", () => ({ count: 5 })).count).toBe(5);
  });
});
