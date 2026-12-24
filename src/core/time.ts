// Calendar days in the organization's time zone (design doc 02 §2.7): the database stores
// instants (timestamptz), people think in days in Brussels.

const DAY_MS = 24 * 3600_000;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** How far `timeZone` is ahead of UTC at `at`, in milliseconds. */
function timeZoneOffset(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)!.value);
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

function parseDay(day: string): number {
  const match = DAY.exec(day);
  if (!match) throw new Error(`not a day: ${day}`);
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** The instant a wall-clock time (as if it were UTC, in ms) happens in `timeZone`. */
function fromWallClock(wall: number, timeZone: string): Date {
  const guess = wall - timeZoneOffset(new Date(wall), timeZone);
  // The offset at the real moment can differ from the one at the guess (DST that night).
  return new Date(wall - timeZoneOffset(new Date(guess), timeZone));
}

/** The instant a calendar day (YYYY-MM-DD) starts in `timeZone`. */
export function startOfDay(day: string, timeZone: string): Date {
  return fromWallClock(parseDay(day), timeZone);
}

/**
 * The instant of a day (YYYY-MM-DD) and time (HH:MM) on the clocks of `timeZone`, e.g. a
 * performance at 20:00 in Brussels. A time skipped by the clock change counts as the
 * hour after it.
 */
export function zonedTime(day: string, time: string, timeZone: string): Date {
  const match = TIME.exec(time);
  if (!match) throw new Error(`not a time: ${time}`);
  return fromWallClock(parseDay(day) + (Number(match[1]) * 60 + Number(match[2])) * 60_000, timeZone);
}

/** The day (YYYY-MM-DD) and time (HH:MM) of an instant on the clocks of `timeZone`. */
export function zonedParts(at: Date, timeZone: string): { day: string; time: string } {
  const local = new Date(at.getTime() + timeZoneOffset(at, timeZone)).toISOString();
  return { day: local.slice(0, 10), time: local.slice(11, 16) };
}

/** The first and last day a date field takes: it also gives 0027 when 27 is typed. */
export const DAY_RANGE = { min: "2000-01-01", max: "2100-12-31" } as const;

/** Whether a date (YYYY-MM-DD, with or without a time) is in that range; far outside it the sums and formats above break. */
export function isPlausibleDate(iso: string): boolean {
  const day = iso.slice(0, 10);
  return day >= DAY_RANGE.min && day <= DAY_RANGE.max;
}

/** The day after (YYYY-MM-DD). */
export function nextDay(day: string): string {
  return new Date(parseDay(day) + DAY_MS).toISOString().slice(0, 10);
}
