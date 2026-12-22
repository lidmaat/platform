"use client";

import { useCallback, useState } from "react";

// What a screen reader should hear after something changed that the buyer cannot see happen: a seat
// added to the basket, the time running out, the hall filling up. One region that stays on the page
// (a region mounted together with its text is often not read), polite: it waits for a pause.

/** `announce(text)` says `text`; `region` must be rendered once, anywhere on the page. */
export function useAnnouncer() {
  const [said, setSaid] = useState({ text: "", count: 0 });
  // The same text twice is still read twice: every other time it ends in a no-break space.
  const announce = useCallback((text: string) => setSaid(({ count }) => ({ text, count: count + 1 })), []);
  const region = (
    <p role="status" aria-live="polite" aria-atomic className="sr-only">
      {said.text}
      {said.count % 2 ? " " : ""}
    </p>
  );
  return { announce, region };
}
