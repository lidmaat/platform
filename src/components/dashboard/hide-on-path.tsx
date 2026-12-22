"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";

/** Leaves out its children on one page (and below it): a reminder that is in the way there, like at the door. */
export function HideOnPath({ path, children }: { path: string; children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === path || pathname.startsWith(`${path}/`)) return null;
  return children;
}
