"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { LinkSpinner } from "@/components/common/link-spinner";
import { cn } from "@/lib/utils";

// Tabs as links: each tab is a page of its own (bookmarks and the back button work). The current one is the longest
// href the path starts with, so a page deeper in a tab keeps it marked; an `exact` tab only marks its own page.

export function TabNav({ label, tabs }: { label: string; tabs: { href: string; label: string; exact?: boolean }[] }) {
  const path = usePathname();
  const current = tabs
    .filter((tab) => path === tab.href || (!tab.exact && path.startsWith(`${tab.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  // On a phone the tabs scroll sideways: bring the current one into view, without scrolling the page.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const tab = nav.current?.querySelector<HTMLElement>("[aria-current]");
    if (nav.current && tab) nav.current.scrollLeft = tab.offsetLeft - (nav.current.clientWidth - tab.offsetWidth) / 2;
  }, [current]);
  return (
    // No negative or own bottom margin: the page's spacing (space-y-*) puts room between the tabs and what follows.
    <nav ref={nav} aria-label={label} className="tab-scroll relative flex gap-1 overflow-x-auto border-b">
      {tabs.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          aria-current={tab.href === current ? "page" : undefined}
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 border-b-2 -outline-offset-2 px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors",
            tab.href === current ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {tab.label}
          <LinkSpinner />
        </Link>
      ))}
    </nav>
  );
}
