import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "./logger";
import { heartbeat, stalled, warnWithoutWorker, watchWorker, WORKER_STALL_MS } from "./worker-watch";

// The worker watches its own heartbeat: a stalled worker exits so its container restarts.

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "lidmaat-watch-"));
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

describe("heartbeat", () => {
  it("writes the time to the heartbeat file and counts as alive", async () => {
    const file = path.join(dir, "beat");
    const now = Date.parse("2026-12-07T12:00:00.000Z");
    await heartbeat(now, file);
    expect(await readFile(file, "utf8")).toBe("2026-12-07T12:00:00.000Z");
    expect(stalled(now + WORKER_STALL_MS)).toBe(false);
    expect(stalled(now + WORKER_STALL_MS + 1)).toBe(true);
  });

  it("still counts when the file cannot be written", async () => {
    const now = Date.now();
    await expect(heartbeat(now, path.join(dir, "missing", "beat"))).resolves.toBeUndefined();
    expect(stalled(now + 1000)).toBe(false);
  });
});

describe("watchWorker", () => {
  it("calls onStall once after the heartbeat stopped, and not while it goes on", async () => {
    vi.useFakeTimers();
    const onStall = vi.fn();
    const stop = watchWorker(onStall, { stallMs: 5_000, everyMs: 1_000 });
    const file = path.join(dir, "beat");

    // Beats every 3 s: never stalled.
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(3_000);
      await heartbeat(Date.now(), file);
    }
    expect(onStall).not.toHaveBeenCalled();

    // No beats any more.
    await vi.advanceTimersByTimeAsync(6_000);
    expect(onStall).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onStall).toHaveBeenCalledOnce();
    stop();
  });

  it("counts from the moment it starts watching", async () => {
    vi.useFakeTimers();
    const onStall = vi.fn();
    const stop = watchWorker(onStall, { stallMs: 5_000, everyMs: 1_000 });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(onStall).not.toHaveBeenCalled();
    stop();
  });
});

describe("warnWithoutWorker", () => {
  it("logs an error at every check while no worker runs, and once when one runs again", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    let worker: "ok" | "late" = "late";
    const stop = warnWithoutWorker(async () => worker, { everyMs: 1_000 });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(error).toHaveBeenCalledTimes(2);
    expect(String(error.mock.calls[0]![0])).toMatch(/WORKER_MODE=inline/);

    worker = "ok";
    await vi.advanceTimersByTimeAsync(3_000);
    expect(info).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledTimes(2);
    stop();
    error.mockRestore();
    info.mockRestore();
  });

  it("stays quiet while a worker runs, and when the check itself fails (the database is down)", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    const stop = warnWithoutWorker(async () => "ok", { everyMs: 1_000 });
    const failing = warnWithoutWorker(() => Promise.reject(new Error("database down")), { everyMs: 1_000 });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(error).not.toHaveBeenCalled();
    stop();
    failing();
    error.mockRestore();
  });
});
