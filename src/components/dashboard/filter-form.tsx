"use client";

import { Loader2Icon } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, type ReactNode, useEffect, useRef, useState, useTransition } from "react";
import { buttonVariants } from "@/components/ui/button";

// A filter form that applies itself: a choice (select, checkbox, date) at once, typed text a moment after the last key.
// The result is a plain address with the filters in it, so a filtered list can still be bookmarked or shared; the page
// starts again at 1. Without JavaScript it is an ordinary GET form (Enter, or the hidden button for screen readers).

/** How long typing has to pause before the list follows. */
const TYPING_PAUSE_MS = 350;

const isTyped = (el: EventTarget) => el instanceof HTMLInputElement && (el.type === "search" || el.type === "text");

export function FilterForm({
  action,
  submitLabel,
  clearLabel,
  className,
  children,
}: {
  action?: string;
  submitLabel: string;
  /** Shows a link that empties the filters; leave it out when none is set. */
  clearLabel?: string;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The fields keep what was typed across a navigation. When the address changes by something else than this form (the
  // sidebar, the back button) they start again from that address, or the next choice would bring the old filters back.
  const search = useSearchParams().toString();
  const [sent, setSent] = useState<string | null>(null);
  const [shown, setShown] = useState({ search, version: 0 });
  if (shown.search !== search) {
    setShown({ search, version: search === sent ? shown.version : shown.version + 1 });
    setSent(null);
  }
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    // Also when the fields start again: what was being typed belongs to the old address.
    [shown.version],
  );

  function apply(form: HTMLFormElement) {
    if (timer.current) clearTimeout(timer.current);
    const query = new URLSearchParams();
    for (const [key, value] of new FormData(form)) if (typeof value === "string" && value.trim()) query.append(key, value.trim());
    const target = action ?? pathname;
    setSent(query.toString());
    startTransition(() => router.replace(query.size ? `${target}?${query}` : target, { scroll: false }));
  }

  // The address this gives is the form's own, so the fields are emptied here.
  function clear(form: HTMLFormElement) {
    for (const el of form.elements) {
      if (el instanceof HTMLSelectElement) el.selectedIndex = 0;
      else if (el instanceof HTMLInputElement && el.type === "checkbox") el.checked = false;
      else if (el instanceof HTMLInputElement) el.value = "";
    }
    apply(form);
    // The link that was pressed goes away with the filters.
    form.querySelector<HTMLElement>("input:not([type=hidden]), select")?.focus();
  }

  return (
    <form
      key={shown.version}
      method="get"
      action={action}
      className={className}
      aria-busy={pending}
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        apply(e.currentTarget);
      }}
      onChange={(e: FormEvent<HTMLFormElement>) => {
        if (!isTyped(e.target)) apply(e.currentTarget);
      }}
      onInput={(e: FormEvent<HTMLFormElement>) => {
        if (!isTyped(e.target)) return;
        const form = e.currentTarget;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => apply(form), TYPING_PAUSE_MS);
      }}
    >
      {children}
      {clearLabel && (
        <Link
          href={action ?? pathname}
          className={buttonVariants({ variant: "ghost" })}
          onClick={(e) => {
            const form = e.currentTarget.closest("form");
            if (!form || e.ctrlKey || e.metaKey || e.shiftKey) return;
            e.preventDefault();
            clear(form);
          }}
        >
          {clearLabel}
        </Link>
      )}
      {pending && <Loader2Icon className="size-4 shrink-0 animate-spin self-center text-muted-foreground" aria-hidden />}
      <button type="submit" className="sr-only">
        {submitLabel}
      </button>
    </form>
  );
}
