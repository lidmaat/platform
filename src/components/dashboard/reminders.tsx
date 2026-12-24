"use client";

import { useState, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import { usePathname } from "next/navigation";

const DAY_SECONDS = 60 * 60 * 24;

/**
 * An advisory notice that can be put away for a day (a cookie, so the server leaves it out on the next page too).
 * Not a security setting: only whether the notice is shown.
 */
export function DismissibleReminder({ cookie, label, children }: { cookie: string; label: string; children: ReactNode }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return (
    <div className="relative">
      {children}
      <button
        type="button"
        aria-label={label}
        title={label}
        className="absolute top-2 right-2 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-black/5 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => {
          document.cookie = `${cookie}=1; max-age=${DAY_SECONDS}; path=/; samesite=lax`;
          setHidden(true);
        }}
      >
        <XIcon className="size-4" aria-hidden />
      </button>
    </div>
  );
}

/** Leaves out its children on one page (and below it): a reminder that is in the way there, like at the door. */
export function HideOnPath({ path, children }: { path: string; children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === path || pathname.startsWith(`${path}/`)) return null;
  return children;
}
