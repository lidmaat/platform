import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

/** Class names joined, with the conflicting Tailwind classes resolved (the last one wins). */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

// Class strings shared by several pages.

/** A link that sits quietly beside something else (back links, "forgot password?"). */
export const quietLink = "text-sm text-muted-foreground underline-offset-4 hover:underline";

/** A link inside a table cell: underlined on hover only. */
export const tableLink = "underline-offset-4 hover:underline";

/** The cookie that remembers whether the admin sidebar is collapsed (written by components/ui/sidebar.tsx, read by the layout). */
export const SIDEBAR_COOKIE_NAME = "sidebar_state";
