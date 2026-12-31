"use client";

import { MinusIcon, PlusIcon, ScanIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { resolveText } from "@/core/text";
import { type Layout, type SeatInfo } from "@/seating/layout";
import { MAX_ZOOM, MIN_ZOOM, type View } from "@/seating/geometry";
import { NO_ZONE, SEAT_RADIUS, type SeatLook, STATE_FILL, StateMark } from "./plan-drawing";

/**
 * The label shown while hovering over a seat: its name and price. Drawn in plan units, so it moves and
 * zooms with the plan; kept inside the visible part of the plan, above the seat when there is room.
 */
export function SeatTooltip({ seat, text, view }: { seat: SeatInfo; text: string; view: View }) {
  const fontSize = 24;
  const pad = 12;
  const width = text.length * fontSize * 0.58 + pad * 2;
  const height = fontSize + pad * 2;
  const above = seat.y - SEAT_RADIUS - 14 - height >= view.y;
  const y = above ? seat.y - SEAT_RADIUS - 14 - height : seat.y + SEAT_RADIUS + 14;
  const x = Math.min(Math.max(seat.x - width / 2, view.x + 4), view.x + view.width - width - 4);
  return (
    <g aria-hidden className="pointer-events-none">
      <rect x={x} y={y} width={width} height={height} rx={8} className="fill-foreground stroke-background" strokeWidth={2} />
      <text
        x={x + width / 2}
        y={y + height / 2}
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={fontSize}
        className="fill-background font-medium"
      >
        {text}
      </text>
    </g>
  );
}

/** In the bar above the canvas, at the right. */
export function ZoomControls({ zoomed, onZoom, onReset }: { zoomed: number; onZoom: (factor: number) => void; onReset: () => void }) {
  const t = useTranslations("seatMap");
  return (
    <div className="flex gap-1 rounded-lg border bg-background/90 p-0.5 shadow-sm">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t("zoomIn")}
        title={t("zoomIn")}
        disabled={zoomed >= MAX_ZOOM}
        onClick={() => onZoom(1.5)}
      >
        <PlusIcon />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t("zoomOut")}
        title={t("zoomOut")}
        disabled={zoomed <= MIN_ZOOM}
        onClick={() => onZoom(1 / 1.5)}
      >
        <MinusIcon />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t("zoomReset")}
        title={t("zoomReset")}
        disabled={zoomed <= MIN_ZOOM}
        onClick={onReset}
      >
        <ScanIcon />
      </Button>
    </div>
  );
}

export function Legend({
  layout,
  seats,
  text,
  showStates,
  showCheckedIn,
  showZones,
  zoneNotes,
  blockedLabel,
}: {
  layout: Layout;
  seats: SeatInfo[];
  text: (value: Parameters<typeof resolveText>[0]) => string;
  showStates: boolean;
  showCheckedIn: boolean;
  showZones: boolean;
  zoneNotes?: Readonly<Record<string, string | null>>;
  blockedLabel: string;
}) {
  const t = useTranslations("seatMap");
  const { counts, tags } = useMemo(() => {
    const counts = new Map<string, number>();
    for (const seat of seats) counts.set(seat.zone ?? "", (counts.get(seat.zone ?? "") ?? 0) + 1);
    return { counts, tags: new Set(seats.flatMap((s) => s.tags)) };
  }, [seats]);
  const swatch = (color: string, shape: "circle" | "square" | "ring" | "dashed" = "circle", state: SeatLook = "available") => (
    <svg viewBox="0 0 20 20" className="size-4 shrink-0" aria-hidden>
      {shape === "square" ? (
        <rect x="2" y="2" width="16" height="16" rx="3" fill={color} />
      ) : (
        <circle cx="10" cy="10" r={shape === "ring" ? 6 : 8} fill={color} />
      )}
      {shape === "ring" && <circle cx="10" cy="10" r="9" fill="none" stroke={color} strokeWidth="1.5" />}
      {shape === "dashed" && <circle cx="10" cy="10" r="6" fill="none" stroke="#fff" strokeWidth="1.5" strokeDasharray="2 2" />}
      <StateMark state={state} x={10} y={10} size={4} />
    </svg>
  );
  return (
    <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm" aria-label={t("legend")}>
      {showZones &&
        layout.zones.map((zone) => {
          // The zone's note (its seat count, unless the page says something else, e.g. a price); null: just the name.
          const note = zoneNotes ? (zoneNotes[zone.key] ?? null) : `(${counts.get(zone.key) ?? 0})`;
          return (
            <li key={zone.key} className="flex items-center gap-2">
              {swatch(zone.color)}
              {text(zone.name)}
              {note && (
                <>
                  {" "}
                  <span className="text-muted-foreground tabular-nums">{note}</span>
                </>
              )}
            </li>
          );
        })}
      {showZones && !zoneNotes && counts.has("") && (
        <li className="flex items-center gap-2">
          {swatch(NO_ZONE)}
          {t("noZone")} <span className="text-muted-foreground">({counts.get("")})</span>
        </li>
      )}
      {tags.has("wheelchair") && (
        <li className="flex items-center gap-2">
          {swatch(NO_ZONE, "square")}
          {t("tags.wheelchair")}
        </li>
      )}
      {tags.has("companion") && (
        <li className="flex items-center gap-2">
          {swatch(NO_ZONE, "ring")}
          {t("tags.companion")}
        </li>
      )}
      {tags.has("restricted_view") && (
        <li className="flex items-center gap-2">
          {swatch(NO_ZONE, "dashed")}
          {t("tags.restricted_view")}
        </li>
      )}
      {showStates &&
        ([...(["held", "sold", "blocked"] as const), ...(showCheckedIn ? (["checked_in"] as const) : [])] as const).map((state) => (
          <li key={state} className="flex items-center gap-2">
            {swatch(STATE_FILL[state]!, "circle", state)}
            {state === "blocked" ? blockedLabel : t(`states.${state}`)}
          </li>
        ))}
    </ul>
  );
}
