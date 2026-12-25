import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { type ReactNode } from "react";
import { cn, quietLink } from "@/lib/utils";

/** The link above a page's title to the page it belongs to. */
export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className={cn(quietLink, "flex w-fit max-w-full items-center gap-1.5 py-1")}>
      <ArrowLeftIcon className="size-4 shrink-0" aria-hidden />
      <span className="truncate">{children}</span>
    </Link>
  );
}
