import { describe, expect, it, vi } from "vitest";
import { createSingleFlight } from "./single-flight";

describe("createSingleFlight", () => {
  it("asks once for callers that come together, and again afterwards", async () => {
    const flight = createSingleFlight<number>();
    let release!: (n: number) => void;
    const job = vi.fn(() => new Promise<number>((resolve) => (release = resolve)));

    const together = [flight.run("a", job), flight.run("a", job), flight.run("a", job)];
    expect(job).toHaveBeenCalledOnce();
    expect(flight.size).toBe(1);
    release(7);
    expect(await Promise.all(together)).toEqual([7, 7, 7]);
    expect(flight.size).toBe(0);

    // Nothing is kept: the next caller asks afresh.
    const later = flight.run("a", job);
    release(8);
    expect(await later).toBe(8);
    expect(job).toHaveBeenCalledTimes(2);
  });

  it("keeps keys apart and shares a failure only with those who waited for it", async () => {
    const flight = createSingleFlight<string>();
    const failing = flight.run("x", () => Promise.reject(new Error("down")));
    const other = flight.run("y", async () => "fine");
    await expect(failing).rejects.toThrow("down");
    expect(await other).toBe("fine");
    expect(await flight.run("x", async () => "back")).toBe("back");
  });
});
