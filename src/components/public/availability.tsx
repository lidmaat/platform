import { getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import type { Availability, PerformanceSale } from "@/core/availability";

type Tone = "default" | "secondary" | "destructive" | "outline";

/** What a buyer reads next to a performance: how many places are left, or why not to order. */
export async function SaleBadge({ sale, availability }: { sale: PerformanceSale; availability: Availability | null }) {
  const t = await getTranslations("public.status");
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
    <Badge variant={tones[key]} className="h-auto shrink whitespace-normal">
      {t(key)}
    </Badge>
  );
}
