import { afterEach, expect, it, vi } from "vitest";
import { learnServerTime, serverNow } from "./server-clock";

afterEach(() => vi.useRealTimers());

it("counts with the server's time when this device's clock is wrong", () => {
  vi.useFakeTimers({ now: new Date("2027-01-01T12:30:00Z") });
  learnServerTime("Fri, 01 Jan 2027 12:00:00 GMT");
  expect(new Date(serverNow())).toEqual(new Date("2027-01-01T12:00:00Z"));
  learnServerTime(null);
  expect(new Date(serverNow())).toEqual(new Date("2027-01-01T12:00:00Z"));
  // Seconds lost on the way are no wrong clock.
  learnServerTime("Fri, 01 Jan 2027 12:29:58 GMT");
  expect(serverNow()).toBe(Date.now());
});
