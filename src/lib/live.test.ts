import { afterEach, describe, expect, it, vi } from "vitest";
import { onReady, pacedRefresh, REFRESH_MAX_MS, REFRESH_MIN_MS, RESYNC_SPREAD_MS } from "./live";

describe("onReady", () => {
  afterEach(() => vi.useRealTimers());

  it("reloads at once on connecting, and spread out on a later ready", () => {
    vi.useFakeTimers();
    const source = new EventTarget() as EventSource;
    const reload = vi.fn();
    const stop = onReady(source, reload);

    source.dispatchEvent(new Event("ready"));
    expect(reload).toHaveBeenCalledOnce();

    // Two in a row: one reload, within the spread.
    source.dispatchEvent(new Event("ready"));
    source.dispatchEvent(new Event("ready"));
    expect(reload).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(RESYNC_SPREAD_MS);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(reload.mock.calls).toEqual([[true], [false]]);

    // Closed before its turn: no reload any more.
    source.dispatchEvent(new Event("ready"));
    stop();
    vi.advanceTimersByTime(RESYNC_SPREAD_MS);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});

// Staff pages read everything again after live changes: paced, so a busy sale with several tabs open does not
// re-render the lists every few seconds per tab, and a hidden tab reads nothing until it is shown.
describe("pacedRefresh", () => {
  afterEach(() => vi.useRealTimers());

  it("shares one read among the changes in the wait, and waits longer while changes keep coming", () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const paced = pacedRefresh(refresh, { visible: () => true });

    paced.poke();
    paced.poke();
    vi.advanceTimersByTime(REFRESH_MIN_MS);
    expect(refresh).toHaveBeenCalledOnce();

    // Busy: a change right after each read doubles the wait, up to the maximum.
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      paced.poke();
      const before = refresh.mock.calls.length;
      let waited = 0;
      while (refresh.mock.calls.length === before) {
        vi.advanceTimersByTime(1000);
        waited += 1000;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([2 * REFRESH_MIN_MS, 4 * REFRESH_MIN_MS, REFRESH_MAX_MS, REFRESH_MAX_MS, REFRESH_MAX_MS]);

    // A quiet moment: back to the shortest wait.
    vi.advanceTimersByTime(REFRESH_MAX_MS + 1);
    paced.poke();
    vi.advanceTimersByTime(REFRESH_MIN_MS);
    expect(refresh).toHaveBeenCalledTimes(7);
    paced.stop();
  });

  it("reads nothing while the tab is hidden, and once when it is shown again", () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    let visible = false;
    const paced = pacedRefresh(refresh, { visible: () => visible });

    paced.poke();
    vi.advanceTimersByTime(REFRESH_MAX_MS);
    paced.poke();
    vi.advanceTimersByTime(REFRESH_MAX_MS);
    expect(refresh).not.toHaveBeenCalled();

    visible = true;
    paced.shown();
    paced.shown();
    expect(refresh).toHaveBeenCalledOnce();
    paced.stop();
  });

  it("reads nothing when shown again without having missed anything, nor after stop", () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const paced = pacedRefresh(refresh, { visible: () => true });
    paced.shown();
    paced.poke();
    paced.stop();
    vi.advanceTimersByTime(REFRESH_MAX_MS);
    expect(refresh).not.toHaveBeenCalled();
  });
});
