import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * The browser's own `<select>`, styled like the inputs. For short lists in forms, where the
 * phone's picker is better than a popup; `Select` (select.tsx) is for the rest.
 */
export function NativeSelect({ className, ...props }: ComponentProps<"select">) {
  return <select className={cn("h-9 rounded-md border border-input bg-background px-2 text-sm", className)} {...props} />;
}
