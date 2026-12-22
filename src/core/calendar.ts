// A month as weeks of days for the buyers' calendar (design doc 05 §3, "Kalender"). Days are
// `YYYY-MM-DD` strings on the organization's clocks, so no time zone gets a say here.

/** The month (`YYYY-MM`) of a day. */
export const monthOf = (day: string): string => day.slice(0, 7);

/** The months with a day in them, in order. */
export const monthsOf = (days: readonly string[]): string[] => [...new Set(days.map(monthOf))].sort();

const utc = (day: string): Date => new Date(`${day}T00:00:00Z`);

/** 0 = Monday … 6 = Sunday: weeks start on Monday in Belgium. */
export const weekdayOf = (day: string): number => (utc(day).getUTCDay() + 6) % 7;

/** The days of a month, `null` where a week has days of the month before or after. */
export function monthWeeks(month: string): (string | null)[][] {
  const first = `${month}-01`;
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const cells: (string | null)[] = Array.from({ length: weekdayOf(first) }, () => null);
  for (let d = 1; d <= days; d++) cells.push(`${month}-${String(d).padStart(2, "0")}`);
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}
