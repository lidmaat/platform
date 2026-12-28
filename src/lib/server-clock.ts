// The time as the server has it. A phone whose clock is wrong would show a basket as over, or as still held when it is not.

const clock = { ahead: 0 };

/** Learns the server's time from an answer's Date header (whole seconds: a small difference is no difference). */
export function learnServerTime(date: string | null, now = Date.now()) {
  const server = date ? Date.parse(date) : NaN;
  if (Number.isNaN(server)) return;
  const ahead = server - now;
  clock.ahead = Math.abs(ahead) > 5000 ? ahead : 0;
}

export const serverNow = () => Date.now() + clock.ahead;
