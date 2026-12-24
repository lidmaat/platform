"use client";

import { cn } from "@/lib/utils";
import { type Layout, type Stage } from "@/seating/layout";
import { type Gap, type Guide } from "@/seating/interact";
import { stageBounds, towardsAudience, type View } from "@/seating/geometry";
import { useMetres } from "./editor-fields";
import { type Measure } from "./editor-tools";

export type Point = { x: number; y: number };

/** The hints shown while dragging or placing: lines it snapped to, distances, a size. */
export type Hints = { guides: Guide[]; gaps: Gap[]; size?: { at: Point; text: string } };

/** Metres along one edge of the plan. Ticks every 1, 2, 5 or 10 m, whatever fits. */
export function Ruler({
  axis,
  from,
  to,
  limit,
  scale,
  offset,
}: {
  axis: "x" | "y";
  from: number;
  to: number;
  limit: number;
  scale: number;
  offset: number;
}) {
  const step = [100, 200, 500, 1000].find((s) => s * scale >= 44) ?? 1000;
  const ticks: number[] = [];
  for (let c = Math.max(0, Math.ceil(from / step) * step); c <= Math.min(to, limit); c += step) ticks.push(c);
  return (
    <div
      className={cn(
        "relative overflow-hidden bg-card font-mono text-[10px] text-muted-foreground tabular-nums",
        axis === "x" ? "border-b" : "border-r",
      )}
      aria-hidden
    >
      {ticks.map((c) => {
        const at = offset + (c - from) * scale;
        return (
          <span
            key={c}
            className={cn(
              "absolute",
              axis === "x" ? "top-0 h-full border-l border-border pt-1 pl-1" : "left-0 w-full border-t border-border pt-0.5 pl-1",
            )}
            style={axis === "x" ? { left: at } : { top: at }}
          >
            {c / 100}
            {c === 0 ? " m" : ""}
          </span>
        );
      })}
    </div>
  );
}

/** A measured distance: the line, its ends and the length in metres (same size on screen). */
export function MeasureLine({ measure, scale }: { measure: Measure; scale: number }) {
  const metres = useMetres();
  const { from, to } = measure;
  const length = Math.round(Math.hypot(to.x - from.x, to.y - from.y));
  const px = 1 / Math.max(scale, 0.01);
  return (
    <g aria-hidden className="pointer-events-none">
      <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} className="stroke-brand-dark" strokeWidth={2.5 * px} />
      <circle cx={from.x} cy={from.y} r={5 * px} className="fill-brand-dark" />
      <circle cx={to.x} cy={to.y} r={5 * px} className="fill-brand-dark" />
      <Tag x={(from.x + to.x) / 2} y={(from.y + to.y) / 2 - 22 * px} text={metres(length)} px={px} />
    </g>
  );
}

/** A small dark label, the same size on screen at any zoom (`px` = plan units per pixel). */
function Tag({ x, y, text, px, className = "fill-brand-dark" }: { x: number; y: number; text: string; px: number; className?: string }) {
  const w = (text.length * 7 + 14) * px;
  return (
    <g>
      <rect x={x - w / 2} y={y - 10 * px} width={w} height={20 * px} rx={5 * px} className={className} />
      <text x={x} y={y} textAnchor="middle" dominantBaseline="central" className="fill-white font-semibold" fontSize={11.5 * px}>
        {text}
      </text>
    </g>
  );
}

/**
 * The lines something snapped to (dashed for the hall, the stage and the row pitch; solid for
 * other items), the free distance to its neighbours, and a size while sizing the stage.
 */
export function GuideLayer({
  hints,
  layout,
  view,
  scale,
  pitch,
}: {
  hints: Hints;
  layout: Layout;
  view: View;
  scale: number;
  pitch: string;
}) {
  const metres = useMetres();
  const px = 1 / Math.max(scale, 0.01);
  const left = Math.max(0, view.x) + 70 * px;
  // On a row pitch, the distances sideways (to the walls) would sit on its label: only up and down.
  const pitched = hints.guides.some((g) => g.kind === "pitch");
  const gaps = pitched ? hints.gaps.filter((g) => g.from.x === g.to.x) : hints.gaps;
  return (
    <g aria-hidden className="pointer-events-none">
      {hints.guides.map((g) => {
        const style = g.kind === "pitch" ? "stroke-success" : "stroke-brand";
        const dash = g.kind === "item" ? undefined : `${6 * px} ${4 * px}`;
        return (
          <g key={`${g.axis}:${g.at}`}>
            {g.axis === "x" ? (
              <line x1={g.at} y1={0} x2={g.at} y2={layout.height} className={style} strokeWidth={1.5 * px} strokeDasharray={dash} />
            ) : (
              <line x1={0} y1={g.at} x2={layout.width} y2={g.at} className={style} strokeWidth={1.5 * px} strokeDasharray={dash} />
            )}
            {g.kind === "pitch" && <Tag x={left} y={g.at - 14 * px} text={pitch} px={px} className="fill-success" />}
          </g>
        );
      })}
      {gaps.map((gap, i) => {
        const vertical = gap.from.x === gap.to.x;
        const bar = 5 * px;
        const ends = [gap.from, gap.to].map((p, j) =>
          vertical ? (
            <line key={j} x1={p.x - bar} y1={p.y} x2={p.x + bar} y2={p.y} className="stroke-destructive" strokeWidth={1.5 * px} />
          ) : (
            <line key={j} x1={p.x} y1={p.y - bar} x2={p.x} y2={p.y + bar} className="stroke-destructive" strokeWidth={1.5 * px} />
          ),
        );
        return (
          <g key={i}>
            <line x1={gap.from.x} y1={gap.from.y} x2={gap.to.x} y2={gap.to.y} className="stroke-destructive" strokeWidth={1.5 * px} />
            {ends}
            <Tag
              x={(gap.from.x + gap.to.x) / 2}
              y={(gap.from.y + gap.to.y) / 2}
              text={metres(gap.length)}
              px={px}
              className="fill-destructive"
            />
          </g>
        );
      })}
      {hints.size && <Tag x={hints.size.at.x} y={hints.size.at.y} text={hints.size.text} px={px} />}
    </g>
  );
}

/** The stage's handles: its two sides (width, both ways from the middle) and its front (depth). */
export function stageHandles(stage: Stage): { handle: "side" | "front"; x: number; y: number }[] {
  const b = stageBounds(stage);
  const middle = stage.y + (towardsAudience(stage) * stage.depth) / 2;
  return [
    { handle: "side", x: b.x, y: middle },
    { handle: "side", x: b.x + b.width, y: middle },
    { handle: "front", x: stage.x, y: stage.y + towardsAudience(stage) * stage.depth },
  ];
}
