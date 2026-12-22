"use client";

import { LayoutTemplateIcon, MinusIcon, PlusIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type Dispatch,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  type SetStateAction,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { type Locale } from "@/core/locale";
import { type LocalizedText } from "@/core/text";
import { cn } from "@/lib/utils";
import {
  addRow,
  addShape,
  addTable,
  deleteSeats,
  emptySlots,
  findGroup,
  GRID,
  itemAt,
  itemBounds,
  itemKeys,
  itemsInBox,
  moveItems,
  moveSeats,
  nextRowLabel,
  nextTableLabel,
  restoreSlots,
  rowDefaults,
  seatAt,
  seatKeysOf,
  seatsInBox,
  setSeatTag,
  setSeatZone,
  snap,
  STAGE_KEY,
  updateStage,
} from "@/seating/edit";
import { allSeats, type Box, type Layout, listSeats, SEAT_HIT, SEAT_RADIUS, type Stage } from "@/seating/layout";
import { anchorsOf, boundsOf, type Gap, gapsAround, type Guide, SNAP_PIXELS, snapLines, snapPoint, snapShift } from "@/seating/interact";
import {
  type Direction,
  fullView,
  MAX_ZOOM,
  MIN_ZOOM,
  nearestSeat,
  panBy,
  revealPoint,
  stageBounds,
  towardsAudience,
  type View,
  zoomAt,
  zoomLevel,
} from "@/seating/geometry";
import { useMetres } from "./editor-fields";
import { type Mode } from "./editor-selection";
import { type Measure, type Tool, TOOL_KEYS, type ToolSettings } from "./editor-tools";
import { PlanBase, RowLetters, SeatGlyph, seatFill, seatLook, TableShapes } from "./plan-drawing";

// The canvas of the seating plan editor: the plan with its rulers in metres, the zoom buttons
// and everything that happens on it by pointer and keyboard (placing, selecting, moving,
// painting, measuring, panning). It keeps the transient state of a gesture (the drag, the
// box, the guide lines); the layout, the selection and the view stay with the editor.

const RULER = 24;

type Point = { x: number; y: number };
type Drag =
  | {
      kind: "move";
      start: Point;
      origin: Layout;
      group: string;
      keys: ReadonlySet<string>;
      anchors: ReturnType<typeof anchorsOf>;
      lines: Guide[];
    }
  | { kind: "stage"; handle: "side" | "front"; origin: Layout; group: string }
  | { kind: "pan"; last: Point }
  | { kind: "box"; start: Point; base: ReadonlySet<string> }
  | { kind: "measure" }
  | { kind: "paint"; group: string; done: Set<string>; on: boolean | null };

const boxOf = (a: Point, b: Point): Box => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});
/** Ctrl/⌘ or Alt held: no grid, no guides (Alt+drag alone moves windows on some desktops). */
const free = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean }) => e.altKey || e.ctrlKey || e.metaKey;
const exact = (v: number) => Math.round(v);
/** The hints shown while dragging or placing: lines it snapped to, distances, a size. */
type Hints = { guides: Guide[]; gaps: Gap[]; size?: { at: Point; text: string } };
const NO_HINTS: Hints = { guides: [], gaps: [] };
const withKeys = (added: { layout: Layout; key: string }) => ({ layout: added.layout, keys: [added.key] });

export function EditorCanvas({
  svgRef,
  layout,
  view,
  setView,
  toPlan,
  tool,
  mode,
  selection,
  onSelect,
  onTool,
  settings,
  measure,
  onMeasure,
  locale,
  text,
  helpId,
  empty,
  onChange,
  onAdd,
  onGestureEnd,
  onDelete,
  onDuplicate,
  onTemplate,
}: {
  svgRef: RefObject<SVGSVGElement | null>;
  layout: Layout;
  view: View;
  setView: Dispatch<SetStateAction<View>>;
  toPlan: (clientX: number, clientY: number) => Point;
  tool: Tool;
  mode: Mode;
  /** Item keys with the item tools, seat keys with the seat tools. */
  selection: ReadonlySet<string>;
  onSelect: (keys: ReadonlySet<string>) => void;
  onTool: (tool: Tool) => void;
  settings: ToolSettings;
  measure: Measure | null;
  onMeasure: Dispatch<SetStateAction<Measure | null>>;
  locale: Locale;
  text: (value: LocalizedText) => string;
  /** The id of the text that describes the canvas for screen readers. */
  helpId: string;
  /** Nothing on the plan yet but its stage: offer the template. */
  empty: boolean;
  onChange: (next: Layout, group?: string) => void;
  onAdd: (next: { layout: Layout; keys: string[] }) => void;
  /** The pointer went up: what was changed in this gesture is one undo step. */
  onGestureEnd: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onTemplate: () => void;
}) {
  const metres = useMetres();
  const t = useTranslations("seatingEditor");
  const canvas = useRef<HTMLDivElement>(null);
  const [marquee, setMarquee] = useState<Box | null>(null);
  const [hints, setHints] = useState<Hints>(NO_HINTS);
  // Where a row or table would go with the row and table tools (follows the pointer).
  const [hover, setHover] = useState<Point | null>(null);
  const [hoverTool, setHoverTool] = useState(tool);
  if (hoverTool !== tool) {
    setHoverTool(tool);
    setHover(null);
  }
  const [box, setBox] = useState({ width: 800, height: 600 });
  // The seat the keyboard is on with the seat tools: arrows move it, Space selects it.
  const [seatCursor, setSeatCursor] = useState<string | null>(null);
  const [hasFocus, setHasFocus] = useState(false);
  const drag = useRef<Drag | null>(null);
  const dragCount = useRef(0);
  // While painting, each stroke builds on the last one even before React re-renders.
  const painted = useRef<Layout>(layout);
  const size = { width: layout.width, height: layout.height };
  const zones = useMemo(() => new Map(layout.zones.map((z) => [z.key, z])), [layout.zones]);
  const look = useMemo(() => seatLook(layout), [layout]);
  const empties = useMemo(() => emptySlots(layout), [layout]);
  const seatInfos = useMemo(() => listSeats(layout), [layout]);
  const cursorSeat = mode === "seats" ? seatInfos.find((s) => s.key === seatCursor) : undefined;

  // The canvas size, for the rulers.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setBox({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const viewCenter = () => ({ x: snap(view.x + view.width / 2), y: snap(view.y + view.height / 2) });

  // Screen pixels per centimetre, and where the view starts on screen (the plan is centred).
  const scale = Math.min(box.width / view.width, box.height / view.height);
  const offset = { x: (box.width - view.width * scale) / 2, y: (box.height - view.height * scale) / 2 };
  // Handles to size the stage by dragging, when it alone is selected.
  const handles = tool === "select" && selection.size === 1 && selection.has(STAGE_KEY) && layout.stage ? stageHandles(layout.stage) : [];

  function add(next: { layout: Layout; keys: string[] }) {
    onAdd(next);
    setHover(null);
    setHints(NO_HINTS);
  }

  /** What the row or table tool adds with its middle at `at`; `preview`: only to draw it. */
  function place(at: Point, preview = false): { layout: Layout; key: string } | null {
    if (tool === "row") {
      const s = settings.row;
      return addRow(
        layout,
        {
          label: nextRowLabel(layout),
          count: s.count,
          numbering: s.numbering,
          center: at,
          seatWidth: s.seatWidth,
          curve: layout.stage ? s.curve : "straight",
          aisleAfter: s.aisle && s.count > 1 ? Math.ceil(s.count / 2) : undefined,
        },
        preview,
      );
    }
    if (tool === "table")
      return addTable(
        layout,
        { label: nextTableLabel(layout), type: settings.table.type, seats: settings.table.seats, center: at },
        preview,
      );
    return null;
  }

  /** Where the pointer places something: on a guide line nearby, else on the grid (or exactly). */
  function placeAt(point: Point, e: Parameters<typeof free>[0]): { point: Point; guides: Guide[] } {
    if (free(e)) return { point: { x: exact(point.x), y: exact(point.y) }, guides: [] };
    return snapPoint(layout, point, SNAP_PIXELS / scale, snap);
  }

  /** The stage handle under a point, when the stage is selected. */
  function handleAt(point: Point) {
    const r = 14 / scale;
    return handles.find((h) => Math.abs(h.x - point.x) <= r && Math.abs(h.y - point.y) <= r)?.handle ?? null;
  }

  /** One stroke of the zone brush on a seat or an empty slot. */
  function paint(target: { seat?: string; slot?: { rowKey: string; slot: number } }, d: Extract<Drag, { kind: "paint" }>) {
    const id = target.seat ?? `${target.slot!.rowKey}:${target.slot!.slot}`;
    if (d.done.has(id)) return;
    d.done.add(id);
    const brush = settings.brush;
    let next = painted.current;
    if (brush.kind === "zone" && target.seat) next = setSeatZone(next, new Set([target.seat]), brush.zone);
    else if (brush.kind === "tag" && target.seat) {
      const seat = allSeats(next).find((s) => s.key === target.seat);
      d.on ??= !seat?.tags?.includes(brush.tag);
      next = setSeatTag(next, new Set([target.seat]), brush.tag, d.on);
    } else if (brush.kind === "remove") {
      // The first stroke decides: removing seats, or putting them back.
      d.on ??= !!target.seat;
      if (d.on && target.seat) next = deleteSeats(next, new Set([target.seat]));
      if (!d.on && target.slot) next = restoreSlots(next, target.slot.rowKey, [target.slot.slot]);
    }
    if (next !== painted.current) {
      painted.current = next;
      onChange(next, d.group);
    }
  }

  function paintTarget(point: Point) {
    const seat = seatAt(layout, point);
    if (seat) return { seat };
    if (settings.brush.kind !== "remove") return null;
    const slot = empties.find((s) => Math.hypot(s.x - point.x, s.y - point.y) <= SEAT_HIT);
    return slot ? { slot } : null;
  }

  function onPointerDown(e: PointerEvent<SVGSVGElement>) {
    const point = toPlan(e.clientX, e.clientY);
    const at = { x: snap(point.x), y: snap(point.y) };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === "row" || tool === "table") {
      const added = place(placeAt(point, e).point);
      if (added) add(withKeys(added));
      return;
    }
    if (tool === "shape") {
      const label = settings.shape.label.trim();
      return add(
        withKeys(
          addShape(layout, {
            type: "rect",
            role: "other",
            ...(label ? { label: { [locale]: label } } : {}),
            x: Math.max(0, at.x - 100),
            y: Math.max(0, at.y - 50),
            width: 200,
            height: 100,
          }),
        ),
      );
    }
    if (tool === "measure") {
      const from = free(e) ? point : at;
      onMeasure({ from, to: from });
      drag.current = { kind: "measure" };
      return;
    }
    if (tool === "paint") {
      const target = paintTarget(point);
      if (target) {
        dragCount.current += 1;
        painted.current = layout;
        const d: Drag = { kind: "paint", group: `paint:${dragCount.current}`, done: new Set(), on: null };
        drag.current = d;
        paint(target, d);
      } else drag.current = { kind: "pan", last: { x: e.clientX, y: e.clientY } };
      return;
    }
    const handle = tool === "select" ? handleAt(point) : null;
    if (handle) {
      dragCount.current += 1;
      drag.current = { kind: "stage", handle, origin: layout, group: `stage:${dragCount.current}` };
      return;
    }
    const hit = mode === "seats" ? seatAt(layout, point) : tool === "select" ? itemAt(layout, point) : null;
    if (hit) {
      if (e.shiftKey) {
        const next = new Set(selection);
        if (next.has(hit)) next.delete(hit);
        else next.add(hit);
        onSelect(next);
        drag.current = null;
        return;
      }
      const moving = selection.has(hit) ? selection : new Set([hit]);
      if (!selection.has(hit)) onSelect(moving);
      dragCount.current += 1;
      const anchors = mode === "items" ? anchorsOf(layout, moving) : { x: [], y: [] };
      drag.current = {
        kind: "move",
        start: point,
        origin: layout,
        group: `drag:${dragCount.current}`,
        keys: moving,
        anchors,
        lines: mode === "items" ? snapLines(layout, moving) : [],
      };
    } else if (e.shiftKey && tool !== "block") {
      drag.current = { kind: "box", start: point, base: selection };
    } else {
      if (tool !== "block") onSelect(new Set());
      drag.current = { kind: "pan", last: { x: e.clientX, y: e.clientY } };
    }
  }

  function onPointerMove(e: PointerEvent<SVGSVGElement>) {
    const d = drag.current;
    if (!d) {
      if (tool === "row" || tool === "table") setHover(placeAt(toPlan(e.clientX, e.clientY), e).point);
      return;
    }
    if (d.kind === "pan") {
      const from = toPlan(d.last.x, d.last.y);
      const to = toPlan(e.clientX, e.clientY);
      d.last = { x: e.clientX, y: e.clientY };
      setView((v) => panBy(v, from.x - to.x, from.y - to.y, size));
      return;
    }
    const point = toPlan(e.clientX, e.clientY);
    if (d.kind === "measure") {
      onMeasure((m) => (m ? { ...m, to: free(e) ? point : { x: snap(point.x), y: snap(point.y) } } : m));
      return;
    }
    if (d.kind === "paint") {
      const target = paintTarget(point);
      if (target) paint(target, d);
      return;
    }
    if (d.kind === "box") {
      const b = boxOf(d.start, point);
      setMarquee(b);
      onSelect(new Set([...d.base, ...(mode === "seats" ? seatsInBox(layout, b) : itemsInBox(layout, b))]));
      return;
    }
    if (d.kind === "stage") {
      const stage = d.origin.stage!;
      const round = free(e) ? exact : snap;
      const next = updateStage(
        d.origin,
        d.handle === "side" ? { width: 2 * round(Math.abs(point.x - stage.x)) } : { depth: round(Math.abs(point.y - stage.y)) },
      );
      onChange(next, d.group);
      const b = stageBounds(next.stage!);
      const front = next.stage!.facing === "down" ? b.y + b.height + 28 / scale : b.y - 28 / scale;
      setHints({
        guides: [],
        gaps: [],
        size: { at: { x: next.stage!.x, y: front }, text: `${metres(next.stage!.width)} × ${metres(next.stage!.depth)}` },
      });
      return;
    }
    // From where the drag started (no drift): onto a guide line nearby, else whole grid steps,
    // so everything stays aligned. Ctrl/⌘ or Alt: exactly where the pointer is.
    const raw = { x: point.x - d.start.x, y: point.y - d.start.y };
    const shift = free(e)
      ? { dx: exact(raw.x), dy: exact(raw.y), guides: [] }
      : mode === "items"
        ? snapShift(d.anchors, d.lines, raw.x, raw.y, SNAP_PIXELS / scale, snap)
        : { dx: snap(raw.x), dy: snap(raw.y), guides: [] };
    const moved = mode === "seats" ? moveSeats(d.origin, d.keys, shift.dx, shift.dy) : moveItems(d.origin, d.keys, shift.dx, shift.dy);
    if (moved !== layout) onChange(moved, d.group);
    const bounds = mode === "items" ? boundsOf(moved, d.keys) : null;
    setHints({ guides: shift.guides, gaps: bounds ? gapsAround(moved, bounds, d.keys) : [] });
  }

  function onPointerUp() {
    drag.current = null;
    setMarquee(null);
    setHints(NO_HINTS);
    onGestureEnd();
  }

  function onKeyDown(e: KeyboardEvent<SVGSVGElement>) {
    const step = e.shiftKey ? 1 : GRID;
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const mod = e.ctrlKey || e.metaKey;
    const arrow = arrows[e.key];
    if (arrow && mode === "seats" && !mod) {
      // The arrows walk over the seats (Ctrl/⌘ + arrows move the selected ones instead).
      e.preventDefault();
      const directions: Record<string, Direction> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
      const current = cursorSeat ?? seatInfos.find((s) => selection.has(s.key));
      const next = current ? nearestSeat(current, directions[e.key]!, seatInfos) : [...seatInfos].sort((a, b) => a.y - b.y || a.x - b.x)[0];
      if (next) {
        setSeatCursor(next.key);
        setView((v) => revealPoint(v, next, SEAT_RADIUS * 3, size));
      }
    } else if (e.key === " " && mode === "seats" && cursorSeat) {
      e.preventDefault();
      const next = new Set(selection);
      if (next.has(cursorSeat.key)) next.delete(cursorSeat.key);
      else next.add(cursorSeat.key);
      onSelect(next);
    } else if (!mod && !e.altKey && TOOL_KEYS.has(e.key.toLowerCase())) {
      onTool(TOOL_KEYS.get(e.key.toLowerCase())!);
    } else if (arrow && selection.size) {
      e.preventDefault();
      // Nudging the same selection again and again undoes as one step.
      const group = `nudge:${[...selection].join()}`;
      onChange(mode === "seats" ? moveSeats(layout, selection, ...arrow) : moveItems(layout, selection, ...arrow), group);
    } else if ((e.key === "Delete" || e.key === "Backspace") && selection.size) {
      e.preventDefault();
      onDelete();
    } else if (e.key === "Escape") {
      onSelect(new Set());
      onMeasure(null);
    } else if (e.key.toLowerCase() === "a" && mod) {
      e.preventDefault();
      onSelect(new Set(mode === "seats" ? seatKeysOf(layout, new Set(itemKeys(layout))) : itemKeys(layout)));
    } else if (e.key.toLowerCase() === "d" && mod && mode === "items" && selection.size) {
      e.preventDefault();
      onDuplicate();
    }
  }

  const zoomed = zoomLevel(view, size);
  // Placing: a faded preview of what the click adds, with the lines it snaps to and its distances.
  const preview = hover && (tool === "row" || tool === "table") ? place(hover, true) : null;
  const previewGroup = preview ? findGroup(preview.layout, preview.key) : undefined;
  const previewBox = preview ? itemBounds(preview.layout, preview.key) : null;
  const shown: Hints =
    hover && preview && previewBox
      ? { guides: snapPoint(layout, hover, 0.5).guides, gaps: gapsAround(preview.layout, previewBox, new Set([preview.key])) }
      : hints;
  const cursor =
    tool === "row" || tool === "table" || tool === "shape" || tool === "measure"
      ? "cursor-crosshair"
      : tool === "paint"
        ? "cursor-cell"
        : "";

  return (
    <div
      className="grid min-h-0 flex-1 overflow-hidden rounded-lg border bg-muted/60"
      style={{ gridTemplateColumns: `${RULER}px 1fr`, gridTemplateRows: `${RULER}px 1fr` }}
    >
      <div className="border-r border-b bg-card" />
      <Ruler axis="x" from={view.x} to={view.x + view.width} limit={layout.width} scale={scale} offset={offset.x} />
      <Ruler axis="y" from={view.y} to={view.y + view.height} limit={layout.height} scale={scale} offset={offset.y} />
      <div ref={canvas} className="relative min-h-0 min-w-0">
        <svg
          ref={svgRef}
          viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
          preserveAspectRatio="xMidYMid meet"
          tabIndex={0}
          role="application"
          aria-label={t("canvas")}
          aria-describedby={helpId}
          className={cn(
            "absolute inset-0 block size-full touch-none select-none outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
            cursor,
          )}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={() => setHover(null)}
          onKeyDown={onKeyDown}
          onFocus={() => setHasFocus(true)}
          onBlur={() => setHasFocus(false)}
        >
          <defs>
            <pattern id="editor-grid" width={100} height={100} patternUnits="userSpaceOnUse">
              <path d="M 50 0 L 50 100 M 0 50 L 100 50" fill="none" className="stroke-border" strokeWidth={1} />
              <path d="M 100 0 L 0 0 0 100" fill="none" className="stroke-input" strokeWidth={1.5} />
            </pattern>
          </defs>
          <rect x={0} y={0} width={layout.width} height={layout.height} className="fill-card stroke-input" strokeWidth={2} />
          <rect x={0} y={0} width={layout.width} height={layout.height} fill="url(#editor-grid)" />
          <PlanBase layout={layout} text={text} stageLabel={t("stageItem")} />
          {empties.map((s) => (
            <circle
              key={`${s.rowKey}:${s.slot}`}
              cx={s.x}
              cy={s.y}
              r={SEAT_RADIUS}
              fill="none"
              className="stroke-muted-foreground"
              strokeWidth={2}
              strokeDasharray="5 5"
              aria-hidden
            />
          ))}
          {allSeats(layout).map((seat) => (
            <g key={seat.key} aria-hidden>
              <SeatGlyph
                seat={seat}
                fill={seatFill(seat.zone, zones)}
                selected={mode === "seats" && selection.has(seat.key)}
                focused={hasFocus && cursorSeat?.key === seat.key}
                {...look(seat)}
              />
            </g>
          ))}
          <RowLetters layout={layout} />
          {mode === "items" &&
            [...selection].map((key) => {
              const b = itemBounds(layout, key);
              return b ? (
                <rect
                  key={`sel-${key}`}
                  x={b.x - 8}
                  y={b.y - 8}
                  width={b.width + 16}
                  height={b.height + 16}
                  rx={10}
                  fill="none"
                  className="stroke-brand"
                  strokeWidth={3}
                  strokeDasharray="12 8"
                />
              ) : null;
            })}
          {marquee && <rect {...marquee} className="fill-brand/10 stroke-brand" strokeWidth={2} strokeDasharray="8 6" />}
          {previewGroup && (
            <g className="pointer-events-none opacity-50" aria-hidden>
              {previewGroup.kind === "table" && (
                <TableShapes layout={{ ...layout, sections: [{ key: "preview", label: {}, groups: [previewGroup] }] }} />
              )}
              {previewGroup.seats.map((seat) => (
                <SeatGlyph key={seat.key} seat={seat} fill={seatFill(seat.zone, zones)} selected={false} {...look(seat)} />
              ))}
            </g>
          )}
          <GuideLayer
            hints={shown}
            layout={layout}
            view={view}
            scale={scale}
            pitch={t("guides.pitch", { distance: metres(rowDefaults(layout).rowPitch) })}
          />
          {handles.map((h) => (
            <rect
              key={`${h.handle}:${h.x}`}
              x={h.x - 7 / scale}
              y={h.y - 7 / scale}
              width={14 / scale}
              height={14 / scale}
              rx={3 / scale}
              className={cn("fill-background stroke-brand", h.handle === "side" ? "cursor-ew-resize" : "cursor-ns-resize")}
              strokeWidth={2 / scale}
            >
              <title>{t(`guides.${h.handle}`)}</title>
            </rect>
          ))}
          {measure && <MeasureLine measure={measure} scale={scale} />}
        </svg>
        <p role="status" className="sr-only">
          {hasFocus && cursorSeat
            ? [
                cursorSeat.groupKind === "table"
                  ? t("live.tableSeat", { seat: cursorSeat.label })
                  : t("live.rowSeat", { row: cursorSeat.groupLabel, seat: cursorSeat.label }),
                selection.has(cursorSeat.key) ? t("live.selectedSeat") : "",
              ]
                .filter(Boolean)
                .join(", ")
            : ""}
        </p>
        {/* Not with a tool that places things: the card would cover where the first row goes. */}
        {empty && tool === "select" && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
            <div className="pointer-events-auto max-w-sm space-y-3 rounded-lg border bg-background p-5 text-center shadow-sm">
              <p className="font-semibold">{t("empty.title")}</p>
              <Button type="button" onClick={onTemplate}>
                <LayoutTemplateIcon />
                {t("empty.template")}
              </Button>
              <p className="text-sm text-muted-foreground">{t("empty.orAdd")}</p>
            </div>
          </div>
        )}
        <div className="absolute right-3 bottom-3 flex items-center gap-0.5 rounded-lg border bg-background p-0.5 shadow-sm">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("zoomOut")}
            title={t("zoomOut")}
            disabled={zoomed <= MIN_ZOOM}
            onClick={() => setView((v) => zoomAt(v, 1 / 1.4, viewCenter(), size))}
          >
            <MinusIcon />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-w-14 px-1 tabular-nums"
            title={t("zoomReset")}
            aria-label={`${Math.round(zoomed * 100)}%, ${t("zoomReset")}`}
            onClick={() => setView(fullView(layout))}
          >
            {Math.round(zoomed * 100)}%
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("zoomIn")}
            title={t("zoomIn")}
            disabled={zoomed >= MAX_ZOOM}
            onClick={() => setView((v) => zoomAt(v, 1.4, viewCenter(), size))}
          >
            <PlusIcon />
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Metres along one edge of the plan. Ticks every 1, 2, 5 or 10 m, whatever fits. */
function Ruler({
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
function MeasureLine({ measure, scale }: { measure: Measure; scale: number }) {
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
function GuideLayer({ hints, layout, view, scale, pitch }: { hints: Hints; layout: Layout; view: View; scale: number; pitch: string }) {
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
function stageHandles(stage: Stage): { handle: "side" | "front"; x: number; y: number }[] {
  const b = stageBounds(stage);
  const middle = stage.y + (towardsAudience(stage) * stage.depth) / 2;
  return [
    { handle: "side", x: b.x, y: middle },
    { handle: "side", x: b.x + b.width, y: middle },
    { handle: "front", x: stage.x, y: stage.y + towardsAudience(stage) * stage.depth },
  ];
}
