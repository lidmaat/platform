"use client";

import { MinusIcon, PlusIcon, ScanIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { resolveText } from "@/core/text";
import { type Locale } from "@/core/locale";
import { type Layout, listSeats, type SeatInfo } from "@/seating/layout";
import {
  type Direction,
  fullView,
  MAX_ZOOM,
  MIN_ZOOM,
  nearestSeat,
  panBy,
  revealPoint,
  type View,
  zoomAt,
  zoomLevel,
} from "@/seating/geometry";
import { type SeatStatus } from "@/core/events";
import {
  NO_ZONE,
  PlanBase,
  RowLetters,
  SEAT_RADIUS,
  SeatGlyph,
  seatFill,
  seatLook,
  type SeatLook,
  STATE_FILL,
  StateMark,
} from "./plan-drawing";

// A seating plan as SVG (design doc 02 §2.8): the stage and shapes, tables, and every seat in the
// color of its zone. One tab stop; the arrow keys move to the nearest seat in that
// direction, and every seat has a spoken label. Zoom with the buttons, +/−, Ctrl/⌘ + scroll
// or pinch; drag to move. Used read-only in the admin now, with seat states later (buyers,
// live hall) and for editing.

/**
 * The visible part of a plan (zoom and pan) with the pointer maths around it: plan units of a
 * point on screen, and zooming with the scroll wheel. In the viewer only Ctrl/⌘ + scroll zooms
 * ("modifier", a plain scroll keeps scrolling the page); in the editor every scroll does ("always").
 */
export function usePlanView(layout: Layout, svg: RefObject<SVGSVGElement | null>, wheel: "modifier" | "always") {
  const [view, setView] = useState<View>(() => fullView(layout));

  /** Plan units of a point on screen. */
  function toPlan(clientX: number, clientY: number) {
    return clientToPlan(svg.current, clientX, clientY) ?? { x: view.x + view.width / 2, y: view.y + view.height / 2 };
  }

  // Not passive, to stop the browser from zooming the whole page (or scrolling it).
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const size = { width: layout.width, height: layout.height };
    const onWheel = (e: WheelEvent) => {
      const modifier = e.ctrlKey || e.metaKey;
      if (wheel === "modifier" && !modifier) return;
      e.preventDefault();
      const at = clientToPlan(el, e.clientX, e.clientY);
      if (at) setView((v) => zoomAt(v, Math.exp(-e.deltaY * (modifier ? 0.01 : 0.002)), at, size));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [svg, wheel, layout.width, layout.height]);

  return { view, setView, toPlan };
}

function clientToPlan(svg: SVGSVGElement | null, clientX: number, clientY: number) {
  const matrix = svg?.getScreenCTM();
  if (!matrix) return null;
  const p = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
  return { x: p.x, y: p.y };
}

/** Where keyboard focus starts: the seat top left on the plan. */
const topLeft = (seats: SeatInfo[]) => [...seats].sort((a, b) => a.y - b.y || a.x - b.x)[0]?.key ?? null;

export function SeatMap({
  layout,
  locale,
  fallback,
  title,
  states,
  selected,
  suggested,
  refused,
  checkedIn,
  onSeatClick,
  pickable = (state) => state === "available",
  showZones = true,
  zoneNotes,
  seatPrices,
  className,
  actions,
}: {
  layout: Layout;
  locale: Locale;
  fallback: Locale;
  /** Name of the map for screen readers, e.g. the plan's name. */
  title: string;
  states?: Readonly<Record<string, SeatStatus>>;
  selected?: ReadonlySet<string>;
  /** Seats to point out as a better choice. */
  suggested?: ReadonlySet<string>;
  /** Seats the server refused (they would leave a single seat): drawn with a red ring. */
  refused?: ReadonlySet<string>;
  /** Seats whose ticket was scanned at the door (the live hall): shown green with a tick. */
  checkedIn?: ReadonlySet<string>;
  /** Makes seats buttons. */
  onSeatClick?: (seatKey: string) => void;
  /** Which seats can be picked (the others are marked unavailable); default: the free ones. */
  pickable?: (state: SeatStatus) => boolean;
  /** List the zones in the legend; a page that shows them elsewhere turns it off. */
  showZones?: boolean;
  /**
   * Said next to each zone in the legend instead of its seat count, e.g. its price for a buyer;
   * null lists just the zone's name.
   */
  zoneNotes?: Readonly<Record<string, string | null>>;
  /**
   * What a seat costs, per zone ("" for seats without one), as text: hovering over a seat shows it
   * ("Row F, seat 12 · € 25,00"), and it is part of the seat's spoken label.
   */
  seatPrices?: Readonly<Record<string, string>>;
  /** Extra controls in the top right corner of the canvas, next to the zoom buttons (e.g. "choose seats for me"). */
  actions?: ReactNode;
  className?: string;
}) {
  const t = useTranslations("seatMap");
  const helpId = useId();
  const svg = useRef<SVGSVGElement>(null);
  const seatRefs = useRef(new Map<string, SVGGElement>());
  const seats = useMemo(() => listSeats(layout), [layout]);
  const zones = useMemo(() => new Map(layout.zones.map((z) => [z.key, z])), [layout]);
  const look = useMemo(() => seatLook(layout), [layout]);
  const { view, setView, toPlan } = usePlanView(layout, svg, "modifier");
  const [focusedKey, setFocusedKey] = useState<string | null>(() => topLeft(seats));
  const [hasFocus, setHasFocus] = useState(false);
  // The seat under the pointer (not on touch: there a tap is a click), for the price label above it.
  const [hovered, setHovered] = useState<string | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragged = useRef(false);
  const moved = useRef(0);
  const pinch = useRef<number | null>(null);
  // While dragging, the view only goes to the svg (not through state): a pan would otherwise
  // render the whole plan on every pointer move. It is put into state when the drag ends.
  const panning = useRef<View | null>(null);
  const size = { width: layout.width, height: layout.height };
  const text = (value: Parameters<typeof resolveText>[0]) => resolveText(value, locale, fallback);

  // A new plan (e.g. after an import) starts again from the whole plan.
  const [shown, setShown] = useState(layout);
  if (shown !== layout) {
    setShown(layout);
    setView(fullView(layout));
    setFocusedKey(topLeft(listSeats(layout)));
  }

  const center = () => ({ x: view.x + view.width / 2, y: view.y + view.height / 2 });
  const zoom = (factor: number, at = center()) => setView((v) => zoomAt(v, factor, at, size));

  function settleView() {
    if (!panning.current) return;
    setView(panning.current);
    panning.current = null;
  }

  function onPointerDown(e: PointerEvent<SVGSVGElement>) {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved.current = 0;
    dragged.current = false;
    pinch.current = null;
  }

  function onPointerMove(e: PointerEvent<SVGSVGElement>) {
    const last = pointers.current.get(e.pointerId);
    if (!last) return;
    // Let go outside the plan, before the drag captured the pointer: no pointerup came here.
    if (e.buttons === 0) return onPointerUp(e);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const all = [...pointers.current.values()];
    if (all.length === 2) {
      // Pinch: zoom by the change in distance between the two fingers.
      settleView();
      const distance = Math.hypot(all[0]!.x - all[1]!.x, all[0]!.y - all[1]!.y);
      if (pinch.current) zoom(distance / pinch.current, toPlan((all[0]!.x + all[1]!.x) / 2, (all[0]!.y + all[1]!.y) / 2));
      pinch.current = distance;
      dragged.current = true;
      return;
    }
    moved.current += Math.hypot(e.clientX - last.x, e.clientY - last.y);
    // A few pixels of wobble is still a click on a seat.
    if (!dragged.current && moved.current < 5) return;
    if (!dragged.current) {
      dragged.current = true;
      // Only now: capturing on pointer down would send the click to the map, not the seat.
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const from = toPlan(last.x, last.y);
    const to = toPlan(e.clientX, e.clientY);
    const next = panBy(panning.current ?? view, from.x - to.x, from.y - to.y, size);
    panning.current = next;
    svg.current?.setAttribute("viewBox", `${next.x} ${next.y} ${next.width} ${next.height}`);
  }

  function onPointerUp(e: PointerEvent<SVGSVGElement>) {
    pointers.current.delete(e.pointerId);
    pinch.current = null;
    settleView();
    // After a pan the pointer is somewhere else without a new pointerenter: drop the label.
    if (dragged.current) setHovered(null);
  }

  function focusSeat(seat: SeatInfo) {
    setFocusedKey(seat.key);
    setView((v) => revealPoint(v, seat, SEAT_RADIUS * 3, size));
    seatRefs.current.get(seat.key)?.focus();
  }

  function onKeyDown(e: KeyboardEvent<SVGSVGElement>) {
    const directions: Record<string, Direction> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
    const current = seats.find((s) => s.key === focusedKey);
    const direction = directions[e.key];
    if (direction && current) {
      e.preventDefault();
      const next = nearestSeat(current, direction, seats);
      if (next) focusSeat(next);
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      zoom(1.5, current ?? center());
    } else if (e.key === "-") {
      e.preventDefault();
      zoom(1 / 1.5, current ?? center());
    } else if ((e.key === "Enter" || e.key === " ") && current && onSeatClick) {
      e.preventDefault();
      if (pickable(states?.[current.key] ?? "available")) onSeatClick(current.key);
    }
  }

  // The spoken label of every seat, worked out when the plan or the seat states change, not
  // on every zoom or move of the focus.
  const interactive = !!onSeatClick;
  const labels = useMemo(() => {
    const result = new Map<string, string>();
    for (const seat of seats) {
      // At a table the label is already the whole code ("J5"), not a number within the table.
      const parts = [
        seat.groupKind === "table" ? t("tableSeat", { seat: seat.label }) : t("rowSeat", { row: seat.groupLabel, seat: seat.label }),
      ];
      const zone = seat.zone ? zones.get(seat.zone) : undefined;
      if (zone) parts.push(t("zone", { zone: resolveText(zone.name, locale, fallback) }));
      for (const tag of seat.tags) parts.push(t(`tags.${tag}`));
      const state = checkedIn?.has(seat.key) ? "checked_in" : states?.[seat.key];
      if (state && state !== "available") parts.push(t(`states.${state}`));
      // What the seat costs, when the page says it: read out with the rest of the label.
      const price = seatPrices?.[seat.zone ?? ""];
      if (price) parts.push(t("price", { price }));
      // A seat to click says it with aria-pressed: in the label too, it is read twice.
      if (!interactive && selected?.has(seat.key)) parts.push(t("selected"));
      if (suggested?.has(seat.key)) parts.push(t("suggested"));
      if (refused?.has(seat.key)) parts.push(t("refused"));
      result.set(seat.key, parts.join(", "));
    }
    return result;
  }, [seats, zones, states, selected, suggested, refused, checkedIn, seatPrices, interactive, t, locale, fallback]);

  // The label shown while hovering over a seat: its name and what it costs, e.g. "Row F, seat 12 · € 25,00".
  const tips = useMemo(() => {
    if (!seatPrices) return null;
    const result = new Map<string, string>();
    for (const seat of seats) {
      const name =
        seat.groupKind === "table" ? t("tableSeat", { seat: seat.label }) : t("rowSeat", { row: seat.groupLabel, seat: seat.label });
      const price = seatPrices[seat.zone ?? ""];
      result.set(seat.key, price ? `${name} · ${price}` : name);
    }
    return result;
  }, [seatPrices, seats, t]);
  const hoveredSeat = hovered ? seats.find((s) => s.key === hovered) : undefined;

  const zoomed = zoomLevel(view, size);

  return (
    <div className={className}>
      {/* Above the canvas, not over it: on a plan whose stage sits at the top edge, controls on top of the canvas hid it. */}
      <div className="mb-2 flex flex-wrap items-center justify-end gap-1">
        {actions}
        <ZoomControls zoomed={zoomed} onZoom={zoom} onReset={() => setView(fullView(layout))} />
      </div>
      <div className="relative overflow-hidden rounded-md border bg-card">
        <svg
          ref={svg}
          viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
          preserveAspectRatio="xMidYMid meet"
          role="group"
          aria-label={title}
          aria-describedby={helpId}
          className="block max-h-[70vh] w-full cursor-grab touch-pan-y select-none active:cursor-grabbing"
          style={{ aspectRatio: `${layout.width} / ${layout.height}` }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={onKeyDown}
          onFocus={() => setHasFocus(true)}
          onBlur={() => setHasFocus(false)}
        >
          <PlanBase layout={layout} text={text} stageLabel={t("stage")} />

          {seats.map((seat) => {
            const state = states?.[seat.key] ?? "available";
            const shown = checkedIn?.has(seat.key) ? "checked_in" : state;
            const fill = seatFill(seat.zone, zones, shown);
            const isSelected = selected?.has(seat.key) ?? false;
            const focused = hasFocus && focusedKey === seat.key;
            return (
              <g
                key={seat.key}
                ref={(el) => {
                  if (el) seatRefs.current.set(seat.key, el);
                  else seatRefs.current.delete(seat.key);
                }}
                role={onSeatClick ? "button" : "img"}
                aria-label={labels.get(seat.key)}
                aria-pressed={onSeatClick ? isSelected : undefined}
                aria-disabled={onSeatClick && !pickable(state) ? true : undefined}
                tabIndex={focusedKey === seat.key ? 0 : -1}
                onFocus={() => setFocusedKey(seat.key)}
                onPointerEnter={
                  tips
                    ? (e) => {
                        if (e.pointerType !== "touch") setHovered(seat.key);
                      }
                    : undefined
                }
                onPointerLeave={tips ? () => setHovered(null) : undefined}
                onClick={() => {
                  if (!dragged.current && pickable(state)) onSeatClick?.(seat.key);
                }}
                className={onSeatClick ? "cursor-pointer outline-none" : "outline-none"}
              >
                <SeatGlyph
                  seat={seat}
                  fill={fill}
                  state={shown}
                  selected={isSelected}
                  suggested={suggested?.has(seat.key)}
                  refused={refused?.has(seat.key)}
                  focused={focused}
                  {...look(seat)}
                />
              </g>
            );
          })}
          {hoveredSeat && tips?.has(hoveredSeat.key) && <SeatTooltip seat={hoveredSeat} text={tips.get(hoveredSeat.key)!} view={view} />}
          <RowLetters layout={layout} />
        </svg>
      </div>
      {/* Buyers do not need the keys on screen; screen readers still hear them. */}
      <p id={helpId} className={onSeatClick ? "sr-only" : "mt-2 text-sm text-muted-foreground"}>
        {onSeatClick ? t("helpInteractive") : t("help")}
      </p>
      <Legend
        layout={layout}
        seats={seats}
        text={text}
        showStates={!!states}
        showCheckedIn={!!checkedIn}
        showZones={showZones}
        zoneNotes={zoneNotes}
      />
    </div>
  );
}

/**
 * The label shown while hovering over a seat: its name and price. Drawn in plan units, so it moves and
 * zooms with the plan; kept inside the visible part of the plan, above the seat when there is room.
 */
function SeatTooltip({ seat, text, view }: { seat: SeatInfo; text: string; view: View }) {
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
function ZoomControls({ zoomed, onZoom, onReset }: { zoomed: number; onZoom: (factor: number) => void; onReset: () => void }) {
  const t = useTranslations("seatMap");
  return (
    <div className="flex gap-1 rounded-md border bg-background/90 p-0.5 shadow-sm">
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

function Legend({
  layout,
  seats,
  text,
  showStates,
  showCheckedIn,
  showZones,
  zoneNotes,
}: {
  layout: Layout;
  seats: SeatInfo[];
  text: (value: Parameters<typeof resolveText>[0]) => string;
  showStates: boolean;
  showCheckedIn: boolean;
  showZones: boolean;
  zoneNotes?: Readonly<Record<string, string | null>>;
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
            {t(`states.${state}`)}
          </li>
        ))}
    </ul>
  );
}
