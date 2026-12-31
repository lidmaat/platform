/** How long nothing may change before it is sent: longer than between two quick presses, shorter than feels like waiting. */
export const PAUSE_MS = 400;

type Send = (key: string, value: number) => Promise<boolean>;

/**
 * Values somebody changes faster than the server answers (a number they type or press up): only the last one of each key is
 * sent, after a pause, one call at a time. `onChange` hears what is not settled yet. `send` says whether it worked; if not, all
 * that was waiting is dropped, because it was built on something that did not happen.
 */
export function createLastValueQueue(onChange: (unsent: ReadonlyMap<string, number>) => void) {
  const unsent = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending = false;
  const tell = () => onChange(new Map(unsent));

  async function flush(send: Send) {
    timer = undefined;
    // The call that is on its way goes on with the rest.
    if (sending) return;
    sending = true;
    try {
      // With a timer something changed just now: wait for the pause.
      for (let next = [...unsent][0]; next && !timer; next = [...unsent][0]) {
        const [key, value] = next;
        if (!(await send(key, value))) unsent.clear();
        else if (unsent.get(key) === value) unsent.delete(key);
        tell();
      }
    } finally {
      sending = false;
    }
  }

  return {
    set(key: string, value: number, send: Send) {
      unsent.set(key, value);
      tell();
      clearTimeout(timer);
      timer = setTimeout(() => void flush(send), PAUSE_MS);
    },
  };
}
