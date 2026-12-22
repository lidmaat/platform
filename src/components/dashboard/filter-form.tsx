"use client";

import { usePathname, useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useEffect, useRef, useTransition } from "react";

// A filter form that applies itself: a choice (select, checkbox, date) at once, typed text a moment after the last key.
// The result is a plain address with the filters in it, so a filtered list can still be bookmarked or shared; the page
// starts again at 1. Without JavaScript it is an ordinary GET form (Enter, or the hidden button for screen readers).

/** How long typing has to pause before the list follows. */
const TYPING_PAUSE_MS = 350;

const isTyped = (el: EventTarget) => el instanceof HTMLInputElement && (el.type === "search" || el.type === "text");

export function FilterForm({
  action,
  submitLabel,
  className,
  children,
}: {
  action?: string;
  submitLabel: string;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  function apply(form: HTMLFormElement) {
    if (timer.current) clearTimeout(timer.current);
    const query = new URLSearchParams();
    for (const [key, value] of new FormData(form)) if (typeof value === "string" && value.trim()) query.append(key, value.trim());
    const target = action ?? pathname;
    startTransition(() => router.replace(query.size ? `${target}?${query}` : target, { scroll: false }));
  }

  return (
    <form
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
      <button type="submit" className="sr-only">
        {submitLabel}
      </button>
    </form>
  );
}
