import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import type { SeatStatus } from "@/core/events";
import { cn } from "@/lib/utils";
import type { SeatInfo } from "@/seating/layout";

const groupOf = (s: SeatInfo) => `${s.sectionKey}/${s.groupKind}/${s.groupLabel}`;

/** The free seats of a plan row by row, as buttons: the same choice as on the drawing, without having to see it. */
export function SeatList({
  seats,
  labels,
  states,
  selected,
  zoneText,
  onSeatClick,
}: {
  seats: SeatInfo[];
  /** The spoken label of each seat, as on the plan. */
  labels: ReadonlyMap<string, string>;
  states?: Readonly<Record<string, SeatStatus>>;
  selected?: ReadonlySet<string>;
  /** The zone of a seat and its price, shown next to its row. */
  zoneText?: (seat: SeatInfo) => string;
  onSeatClick: (seatKey: string) => void;
}) {
  const t = useTranslations("seatMap");
  const isFree = (s: SeatInfo) => (states?.[s.key] ?? "available") === "available";
  // A seat that someone takes while the list is open stays in it, disabled: removing it would lose the keyboard focus.
  const [atStart] = useState(() => new Set(seats.filter(isFree).map((s) => s.key)));
  const groups = useMemo(() => Object.values(Object.groupBy(seats, groupOf)) as SeatInfo[][], [seats]);
  const shown = groups
    .map((group) => ({ first: group[0]!, free: group.filter(isFree), seats: group.filter((s) => isFree(s) || atStart.has(s.key)) }))
    .filter((group) => group.seats.length > 0);
  if (shown.length === 0) return <p>{t("list.none")}</p>;
  return (
    <ul className="max-h-[70vh] divide-y overflow-y-auto rounded-xl border bg-card">
      {shown.map(({ first, free, seats: inGroup }) => (
        <li key={groupOf(first)} className="space-y-2 px-4 py-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4">
            <h2 className="font-semibold">{t(first.groupKind === "table" ? "list.table" : "list.row", { label: first.groupLabel })}</h2>
            <p className="text-sm text-muted-foreground">
              {[...new Set(zoneText ? inGroup.map(zoneText).filter(Boolean) : []), t("list.free", { count: free.length })].join(" · ")}
            </p>
          </div>
          <ul className="flex flex-wrap gap-2">
            {inGroup.map((s) => {
              const chosen = selected?.has(s.key) ?? false;
              return (
                <li key={s.key}>
                  <button
                    type="button"
                    aria-label={labels.get(s.key)}
                    aria-pressed={chosen}
                    aria-disabled={!isFree(s) || undefined}
                    onClick={() => isFree(s) && onSeatClick(s.key)}
                    className={cn(
                      buttonVariants({ variant: chosen ? "default" : "outline" }),
                      "h-11 min-w-11 tabular-nums aria-disabled:line-through aria-disabled:opacity-50",
                    )}
                  >
                    {[s.label, ...s.tags.map((tag) => t(`tags.${tag}`))].join(" · ")}
                  </button>
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ul>
  );
}
