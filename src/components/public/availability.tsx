import { getFormatter, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import type { Availability, PerformanceSale } from "@/core/availability";
import { cn } from "@/lib/utils";

type Tone = "default" | "secondary" | "destructive" | "outline";

/** What a buyer reads next to a performance: how many places are left, or why not to order. */
export async function SaleBadge({
  sale,
  availability,
  salesStartAt = null,
  narrow = false,
}: {
  sale: PerformanceSale;
  availability: Availability | null;
  /** When a sale that has not started does. */
  salesStartAt?: Date | null;
  /** In a column that can be 41 pixels wide (the calendar on a phone): fewer words, and long ones break. */
  narrow?: boolean;
}) {
  const [t, format] = await Promise.all([getTranslations("public.status"), getFormatter()]);
  const tones: Record<Exclude<PerformanceSale, "open"> | Availability, Tone> = {
    cancelled: "outline",
    closed: "outline",
    ended: "outline",
    not_started: "outline",
    available: "secondary",
    few_left: "default",
    all_held: "outline",
    sold_out: "destructive",
  };
  const key = sale !== "open" ? sale : (availability ?? "sold_out");
  return (
    // A long text ("everything is in a basket") wraps on a phone.
    <Badge
      variant={tones[key]}
      className={cn("h-auto shrink whitespace-normal", narrow && "max-w-full rounded-md px-0.5 [overflow-wrap:anywhere] hyphens-auto")}
    >
      {salesStartAt
        ? t("from", { when: format.dateTime(salesStartAt, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) })
        : t(narrow && key === "all_held" ? "all_held_short" : key)}
    </Badge>
  );
}
