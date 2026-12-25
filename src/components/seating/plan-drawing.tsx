"use client";

import { useTranslations } from "next-intl";
import { memo, useMemo } from "react";
import { type SeatStatus } from "@/core/events";
import { type Locale } from "@/core/locale";
import { contrastRatio, oppositeColor } from "@/core/organization";
import { resolveText } from "@/core/text";
import { cn } from "@/lib/utils";
import { contentFrame } from "@/seating/items";
import { allSeats, type Layout, SEAT_RADIUS, type SeatStyle, seatsPerZone, type SeatTag } from "@/seating/layout";
import { facingAngle, stageBounds, stagePath } from "@/seating/geometry";

// Drawing a seating plan in SVG: shared by the seat map (viewing, buying) and the editor,
// so both look the same. Only shapes; interaction and labels for screen readers stay with
// the component that uses them. Sizes are in centimetres, like the plan.

export { SEAT_RADIUS };

// Colors of the drawing itself, not CSS tokens: text on a seat is chosen by computing the
// contrast with its fill, which needs the value. The background is the card (--surface).
const PLAN_BACKGROUND = "#ffffff";
/** Seats without a zone; dark enough to see on the background (WCAG 1.4.11: 3:1). */
export const NO_ZONE = "#64748b";
/** What a seat shows: its status, or (in the live hall) that its ticket was scanned at the door. */
export type SeatLook = SeatStatus | "checked_in";

/** Seats that cannot be chosen (exempt from 1.4.11); each also has its own mark. */
export const STATE_FILL: Partial<Record<SeatLook, string>> = {
  held: "#f59e0b",
  sold: "#a3a3a3",
  blocked: "#525252",
  checked_in: "#15803d",
};

const textOn = (fill: string) => (contrastRatio(fill, "#ffffff") >= 3 ? "#ffffff" : "#111111");

/** A zone color that is hard to see on the plan's background. */
export const faintOnPlan = (color: string) => contrastRatio(color, PLAN_BACKGROUND) < 3;

/**
 * The mark on a seat instead of its label: a cross for blocked, a stroke for sold (a tick once in), so the
 * two differ by shape and not only by grey. Centred on (x, y), `size` from the centre.
 */
export function StateMark({ state, x, y, size }: { state: SeatLook; x: number; y: number; size: number }) {
  if (state === "checked_in") {
    // In: a tick, white on the green.
    return (
      <path
        d={`M${x - size * 0.9} ${y}L${x - size * 0.25} ${y + size * 0.7}L${x + size} ${y - size * 0.7}`}
        fill="none"
        stroke="#ffffff"
        strokeWidth={size * 0.3}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  }
  if (state === "blocked") {
    return (
      <path
        d={`M${x - size} ${y - size}L${x + size} ${y + size}M${x + size} ${y - size}L${x - size} ${y + size}`}
        stroke="#ffffff"
        strokeWidth={size * 0.3}
        strokeLinecap="round"
      />
    );
  }
  if (state === "sold")
    return <path d={`M${x - size} ${y + size}L${x + size} ${y - size}`} stroke="#404040" strokeWidth={size * 0.3} strokeLinecap="round" />;
  // Held (in someone's basket): two bars, like "pause", dark on the amber.
  if (state === "held")
    return (
      <path
        d={`M${x - size * 0.45} ${y - size * 0.8}V${y + size * 0.8}M${x + size * 0.45} ${y - size * 0.8}V${y + size * 0.8}`}
        stroke="#404040"
        strokeWidth={size * 0.3}
        strokeLinecap="round"
      />
    );
  return null;
}

/** The fill of a seat: its state's color, else its zone's, else grey. */
export function seatFill(
  zone: string | null | undefined,
  zones: ReadonlyMap<string, { color: string }>,
  state: SeatLook = "available",
): string {
  return STATE_FILL[state] ?? (zone ? (zones.get(zone)?.color ?? NO_ZONE) : NO_ZONE);
}

/** The stage (with its label, "Podium" by default). */
function StageShape({
  layout,
  text,
  fallback,
}: {
  layout: Layout;
  text: (value: NonNullable<Layout["shapes"][number]["label"]>) => string;
  fallback: string;
}) {
  const stage = layout.stage;
  if (!stage) return null;
  const box = stageBounds(stage);
  // The label sits where the stage is deepest: its middle, nearer the back for an arc.
  const toFront = stage.facing === "down" ? 1 : -1;
  const y = stage.y + toFront * stage.depth * (stage.shape === "arc" ? 0.42 : 0.5);
  return (
    <g aria-hidden>
      <path d={stagePath(stage)} className="fill-brand-tint stroke-brand" strokeWidth={3} />
      <text
        x={stage.x}
        y={y}
        textAnchor="middle"
        dominantBaseline="central"
        className="pointer-events-none fill-brand-dark font-medium"
        fontSize={Math.min(36, box.height * 0.3)}
      >
        {stage.label ? text(stage.label) || fallback : fallback}
      </text>
    </g>
  );
}

/** Other shapes (bar, pillar, an old-style stage). */
function PlanShapes({ layout, text }: { layout: Layout; text: (value: NonNullable<Layout["shapes"][number]["label"]>) => string }) {
  return layout.shapes.map((shape) => {
    const cx = shape.x + shape.width / 2;
    const cy = shape.y + shape.height / 2;
    const style = shape.role === "stage" ? "fill-brand-tint stroke-brand" : "fill-muted stroke-border";
    return (
      <g key={shape.key} transform={shape.rotation ? `rotate(${shape.rotation} ${cx} ${cy})` : undefined} aria-hidden>
        {shape.type === "ellipse" ? (
          <ellipse cx={cx} cy={cy} rx={shape.width / 2} ry={shape.height / 2} className={style} strokeWidth={2} />
        ) : (
          <rect x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={8} className={style} strokeWidth={2} />
        )}
        {shape.label && (
          <text
            x={cx}
            y={cy}
            textAnchor="middle"
            dominantBaseline="central"
            className="pointer-events-none fill-foreground font-medium"
            fontSize={28}
          >
            {text(shape.label)}
          </text>
        )}
      </g>
    );
  });
}

/** Tables with their letter (their seats are drawn separately). */
export function TableShapes({ layout }: { layout: Layout }) {
  return layout.sections.flatMap((section) =>
    section.groups.flatMap((group) => {
      if (group.kind !== "table") return [];
      const { x, y, width, height, rotation, type } = group.shape;
      const cx = x + width / 2;
      const cy = y + height / 2;
      return [
        <g key={group.key} aria-hidden transform={rotation ? `rotate(${rotation} ${cx} ${cy})` : undefined}>
          {type === "round" ? (
            <ellipse cx={cx} cy={cy} rx={width / 2} ry={height / 2} className="fill-muted stroke-border" strokeWidth={2} />
          ) : (
            <rect x={x} y={y} width={width} height={height} rx={6} className="fill-muted stroke-border" strokeWidth={2} />
          )}
          <text
            x={cx}
            y={cy}
            textAnchor="middle"
            dominantBaseline="central"
            className="pointer-events-none fill-muted-foreground font-semibold"
            fontSize={24}
          >
            {group.label}
          </text>
        </g>,
      ];
    }),
  );
}

/** How a plan draws a seat: its style, and (chairs only) the way it faces, towards the stage. */
export function seatLook(layout: Layout): (seat: { x: number; y: number }) => { style: SeatStyle; facing: number } {
  const style = layout.seatStyle ?? "round";
  const stage = layout.stage;
  return (seat) => ({ style, facing: style === "chair" ? facingAngle(stage, seat.x, seat.y) : 0 });
}

/**
 * One seat: its shape (by tag), label, and rings for selected/focused. Place inside a <g>. Memoised: a seat object only
 * changes when the seat does, so a plan redraws just what changed.
 */
export const SeatGlyph = memo(function SeatGlyph({
  seat,
  fill,
  state = "available",
  selected = false,
  suggested = false,
  refused = false,
  focused = false,
  style = "round",
  facing = 0,
}: {
  seat: { x: number; y: number; label: string; tags?: readonly SeatTag[] };
  fill: string;
  state?: SeatLook;
  selected?: boolean;
  /** A better choice to point out (e.g. after a seat was refused). */
  suggested?: boolean;
  /** A seat the server refused (it would leave a single seat): a red ring, like chosen but wrong. */
  refused?: boolean;
  focused?: boolean;
  style?: SeatStyle;
  /** Degrees clockwise from "up"; the backrest is on the opposite side. */
  facing?: number;
}) {
  const { x, y, label } = seat;
  const tags = seat.tags ?? [];
  const r = SEAT_RADIUS;
  const chair = style === "chair" && !tags.includes("wheelchair");
  // A chair's cushion sits 4 off-centre towards the stage (the backrest is behind it), so the
  // label and marks follow it; the number turns with the chair (see labelTurn).
  const radians = (facing * Math.PI) / 180;
  const cx = chair ? Math.round((x + 4 * Math.sin(radians)) * 100) / 100 : x;
  const cy = chair ? Math.round((y - 4 * Math.cos(radians)) * 100) / 100 : y;
  // The number turns with its chair, but never past a quarter turn: it must not end up upside down.
  const labelTurn = !chair ? 0 : facing > 90 ? facing - 180 : facing < -90 ? facing + 180 : facing;
  // A chosen seat turns the opposite of its own color (the number is picked for contrast with it)
  // next to its brand ring, so it stands out whatever color its zone has; the zone color stays on
  // the companion ring. A fixed color would vanish into a zone of the same hue (e.g. a teal zone
  // next to the brand's dark teal).
  const body = selected ? oppositeColor(fill) : fill;
  const onBody = textOn(body);
  return (
    <>
      {tags.includes("wheelchair") ? (
        <rect x={x - r} y={y - r} width={r * 2} height={r * 2} rx={6} fill={body} />
      ) : chair ? (
        <g transform={facing ? `rotate(${facing} ${x} ${y})` : undefined}>
          <rect x={x - r + 2} y={y - r} width={r * 2 - 4} height={r * 2 - 14} rx={7} fill={body} />
          <rect x={x - r} y={y + r - 10} width={r * 2} height={10} rx={5} fill={body} />
        </g>
      ) : (
        <circle cx={x} cy={y} r={r} fill={body} />
      )}
      {tags.includes("companion") && <circle cx={x} cy={y} r={r + 5} fill="none" stroke={fill} strokeWidth={3} />}
      {tags.includes("restricted_view") && (
        <circle cx={x} cy={y} r={r - 3} fill="none" stroke={onBody} strokeWidth={2} strokeDasharray="4 4" />
      )}
      {state === "blocked" || state === "sold" || state === "held" || state === "checked_in" ? (
        <StateMark state={state} x={cx} y={cy} size={10} />
      ) : (
        <text
          x={cx}
          y={cy}
          transform={labelTurn ? `rotate(${labelTurn} ${cx} ${cy})` : undefined}
          textAnchor="middle"
          dominantBaseline="central"
          fill={onBody}
          fontSize={label.length > 2 ? 14 : 17}
          fontWeight={600}
          className="pointer-events-none"
        >
          {label}
        </text>
      )}
      {suggested && !selected && !refused && (
        <circle cx={x} cy={y} r={r + 6} fill="none" className="stroke-brand-dark" strokeWidth={3} strokeDasharray="6 5" />
      )}
      {refused && !selected && <circle cx={x} cy={y} r={r + 6} fill="none" className="stroke-destructive" strokeWidth={4} />}
      {selected && <circle cx={x} cy={y} r={r + 6} fill="none" className="stroke-brand-dark" strokeWidth={4} />}
      {focused && <circle cx={x} cy={y} r={r + 10} fill="none" className="stroke-ring" strokeWidth={4} />}
    </>
  );
});

/** What lies under the seats: the stage, the free shapes and the tables. */
export function PlanBase({
  layout,
  text,
  stageLabel,
}: {
  layout: Layout;
  text: (value: NonNullable<Layout["shapes"][number]["label"]>) => string;
  stageLabel: string;
}) {
  return (
    <>
      <StageShape layout={layout} text={text} fallback={stageLabel} />
      <PlanShapes layout={layout} text={text} />
      <TableShapes layout={layout} />
    </>
  );
}

// A small, still picture of a seating plan, e.g. when choosing one for a performance: the
// stage, tables and seats in their zone colours, and the zones with their seats below it.
// Not interactive; the zones list says in words what the picture shows.

export function PlanPreview({
  layout,
  locale,
  fallback,
  className,
}: {
  layout: Layout;
  locale: Locale;
  fallback: Locale;
  className?: string;
}) {
  const t = useTranslations("seatMap");
  const text = (value: Parameters<typeof resolveText>[0]) => resolveText(value, locale, fallback);
  const zones = useMemo(() => new Map(layout.zones.map((z) => [z.key, z])), [layout.zones]);
  const counts = useMemo(() => seatsPerZone(layout), [layout]);
  const seats = allSeats(layout);
  const frame = contentFrame(layout);

  return (
    <div className={cn("space-y-2", className)}>
      <svg
        viewBox={`${frame.x} ${frame.y} ${frame.width} ${frame.height}`}
        className="block max-h-56 w-full rounded-md border bg-card"
        aria-hidden
      >
        <PlanBase layout={layout} text={text} stageLabel={t("stage")} />
        {seats.map((seat) => (
          <circle
            key={seat.key}
            cx={seat.x}
            cy={seat.y}
            r={SEAT_RADIUS}
            fill={seat.zone ? (zones.get(seat.zone)?.color ?? NO_ZONE) : NO_ZONE}
          />
        ))}
      </svg>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {layout.zones
          .filter((z) => counts.get(z.key))
          .map((z) => (
            <li key={z.key} className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-full" style={{ background: z.color }} aria-hidden />
              {text(z.name) || z.key}
              <span className="tabular-nums">({counts.get(z.key)})</span>
            </li>
          ))}
        {counts.get("") ? (
          <li className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-full" style={{ background: NO_ZONE }} aria-hidden />
            {t("noZone")}
            <span className="tabular-nums">({counts.get("")})</span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

/** The row letter at both ends of every row, like the signs in a hall. */
export function RowLetters({ layout }: { layout: Layout }) {
  return layout.sections.flatMap((s) =>
    s.groups.flatMap((g) => {
      if (g.kind !== "row" || g.seats.length === 0) return [];
      const first = g.seats[0];
      const last = g.seats[g.seats.length - 1];
      if (!first || !last) return [];
      const second = g.seats[1] ?? { x: first.x + 1, y: first.y };
      const before = g.seats[g.seats.length - 2] ?? { x: last.x - 1, y: last.y };
      // A seat width beyond each end, along the row's direction there.
      const out = (a: { x: number; y: number }, b: { x: number; y: number }) => {
        const len = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        // Rounded: Math.hypot differs in the last digit between server and browser (hydration).
        const round = (n: number) => Math.round(n * 100) / 100;
        return { x: round(a.x + ((a.x - b.x) / len) * 46), y: round(a.y + ((a.y - b.y) / len) * 46) };
      };
      return [out(first, second), out(last, before)].map((p, i) => (
        <text
          key={`${g.key}:${i}`}
          x={p.x}
          y={p.y}
          textAnchor="middle"
          dominantBaseline="central"
          className="pointer-events-none fill-muted-foreground font-semibold"
          fontSize={26}
          aria-hidden
        >
          {g.label}
        </text>
      ));
    }),
  );
}
