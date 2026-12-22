"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

/**
 * Whether a link may leave a page with unsaved changes: when `beforeLeave` succeeds (the changes were
 * saved), or else when the person confirms leaving without them. A `beforeLeave` that throws counts as
 * not succeeded.
 */
export async function mayLeave(beforeLeave: (() => Promise<boolean>) | undefined, confirm: () => boolean): Promise<boolean> {
  if (beforeLeave && (await beforeLeave().catch(() => false))) return true;
  return confirm();
}

/**
 * Asks before leaving with unsaved changes: `beforeunload` when the tab closes or reloads, and a
 * click interceptor (capture phase, so before React's own link handling) for links within the app.
 * With `beforeLeave` (e.g. saving first) an internal link waits for it and goes when it succeeds;
 * when it does not (a save conflict, no network) or there is none, the link asks `window.confirm`
 * first, so a link never silently does nothing.
 */
export function useUnsavedGuard(dirty: boolean, beforeLeave?: () => Promise<boolean>) {
  const router = useRouter();
  const t = useTranslations("common");
  // Kept in a ref: the interceptor must see the latest values without re-registering.
  const state = useRef({ dirty, beforeLeave });
  useEffect(() => {
    state.current = { dirty, beforeLeave };
  });

  // Closing or reloading the tab.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // A link within the app does not unload the page.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const { dirty, beforeLeave } = state.current;
      if (!dirty || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const url = new URL(link.href);
      if (url.origin !== window.location.origin) return;
      e.preventDefault();
      e.stopPropagation();
      void mayLeave(beforeLeave, () => window.confirm(t("unsavedLeave"))).then(
        (leave) => leave && router.push(url.pathname + url.search + url.hash),
      );
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [router, t]);
}
