import { zonedParts, zonedTime } from "@/core/time";

// The value of an <input type="datetime-local">, on the clocks of the organization.

export function zonedInput(at: Date | null, timeZone: string): string {
  if (!at) return "";
  const { day, time } = zonedParts(at, timeZone);
  return `${day}T${time}`;
}

/** The instant for the API; null when the field is empty. */
export function zonedInputTime(value: string, timeZone: string): string | null {
  const [day, time] = value.split("T");
  return day && time ? zonedTime(day, time.slice(0, 5), timeZone).toISOString() : null;
}
