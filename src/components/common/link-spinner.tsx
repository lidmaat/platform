"use client";

import { Loader2Icon, type LucideIcon } from "lucide-react";
import { useLinkStatus } from "next/link";

/** Inside a link: turns while the page it leads to is on its way, else shows `icon` (or nothing). */
export function LinkSpinner({ icon: Icon }: { icon?: LucideIcon }) {
  if (useLinkStatus().pending) return <Loader2Icon className="size-4 shrink-0 animate-spin" aria-hidden />;
  return Icon ? <Icon /> : null;
}
