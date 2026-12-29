"use client";

import { Loader2Icon } from "lucide-react";
import { type ComponentProps, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The button pressed last on this page. */
let lastPressed: string | null = null;

/**
 * A button for something that takes a moment: while `pending` it cannot be pressed. When several buttons share one `pending`, only the
 * one that was pressed turns (Enter in a form counts as pressing its submit button). The spinner takes the place of the icon.
 */
export function BusyButton({
  pending,
  disabled,
  className,
  onClick,
  children,
  ...props
}: ComponentProps<typeof Button> & { pending: boolean }) {
  const id = useId();
  const [was, setWas] = useState(false);
  const [spins, setSpins] = useState(false);
  if (pending !== was) {
    setWas(pending);
    setSpins(pending && lastPressed === id);
  }
  return (
    <Button
      {...props}
      disabled={disabled || pending}
      aria-busy={spins}
      className={cn(spins && "[&>svg:not(.animate-spin)]:hidden", className)}
      onClick={(event) => {
        lastPressed = id;
        onClick?.(event);
      }}
    >
      {spins && <Loader2Icon className="animate-spin" aria-hidden />}
      {children}
    </Button>
  );
}
