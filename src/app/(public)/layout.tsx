import type { ReactNode } from "react";
import { PublicShell } from "@/components/public/public-shell";

// The buyer pages (home, events, the order page, paying) share one frame: the organization on top,
// "Tickets by Lidmaat" below. In a layout, so a page that is loading or failed shows inside it too.
export default function PublicLayout({ children }: { children: ReactNode }) {
  return <PublicShell>{children}</PublicShell>;
}
