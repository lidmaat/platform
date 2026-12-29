"use client";

import {
  ChevronDownIcon,
  CircleCheckIcon,
  EyeIcon,
  LayoutTemplateIcon,
  ListIcon,
  PaletteIcon,
  Redo2Icon,
  SaveIcon,
  Settings2Icon,
  TriangleAlertIcon,
  Undo2Icon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { resolveText } from "@/core/text";
import { type Locale } from "@/core/locale";
import { apiRequest } from "@/lib/api-client";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { cn } from "@/lib/utils";
import { duplicateItems } from "@/seating/edit";
import { deleteItems, itemBounds, itemKeys, STAGE_KEY, deleteSeats, groupsOfSeats, seatKeysOf } from "@/seating/items";
import { allSeats, countSeats, type Layout, seatsPerZone } from "@/seating/layout";
import { closeGroup, type History, record, redo, startHistory, undo } from "@/seating/interact";
import { layoutIssues, layoutWarnings } from "@/seating/rules";
import { fullView, revealPoint } from "@/seating/geometry";
import { BuyerPreview, SettingsDialog, TemplateDialog } from "./editor-dialogs";
import { useMetres } from "./editor-fields";
import { CheckPanel } from "./editor-forms";
import { SelectionPanel } from "./editor-selection";
import { initialToolSettings, type Measure, seatTools, type Tool, TOOL_GROUPS, ToolPanel, type ToolSettings } from "./editor-tools";
import { EditorCanvas } from "./editor-canvas";
import { usePlanView } from "./seat-map";

// The seating plan editor (layout A): a tool bar on top (select, single seats,
// row, block, table, shape, zone brush, measure), the plan with rulers in metres and zoom in
// the middle, a status bar below it, and a side panel for the chosen tool or selection.
// Click selects, Shift+click adds, Shift+drag on an empty spot selects everything in a box;
// dragging moves, dragging an empty spot pans. Ctrl/⌘+Z undoes, Ctrl/⌘+Shift+Z (or Ctrl+Y)
// redoes. Changes are saved by themselves shortly after the last one, with the revision
// they started from, so nothing someone else saved in between is overwritten.

type SaveState = "idle" | "saving" | "conflict" | "error";

/** Quiet time after the last change before saving by itself. */
const AUTOSAVE_DELAY = 1500;
const RETRY_DELAY = 10_000;

/** Keys typed into a text field are the field's own (its undo, its letters). */
const ownKeys = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  target.matches("input:not([type=range]):not([type=checkbox]):not([type=color]), textarea, select, [contenteditable]");

export function SeatingEditor({
  planId,
  planName,
  initialLayout,
  initialRevision,
  locale,
  fallback,
}: {
  planId: string;
  planName: string;
  initialLayout: Layout;
  initialRevision: number;
  locale: Locale;
  fallback: Locale;
}) {
  const metres = useMetres();
  const router = useRouter();
  const t = useTranslations("seatingEditor");
  const toolText = useTranslations("seatingEditor.tools");
  const helpId = useId();
  const svg = useRef<SVGSVGElement>(null);
  const [history, setHistory] = useState<History<Layout>>(() => startHistory(initialLayout));
  const layout = history.present;
  // The layout as last saved: unsaved = anything else.
  const [savedLayout, setSavedLayout] = useState(initialLayout);
  // The revision the next save builds on, and the save in flight: a save waits for the one
  // before it, so it sends the revision that one got (also when the editor is closed).
  const revision = useRef(initialRevision);
  const inFlight = useRef<Promise<unknown>>(Promise.resolve());
  // A layout that was sent without an answer: maybe it is stored. Sent again first, so its revision is known.
  const unanswered = useRef<Layout | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  // Bumped on undo/redo, so side-panel forms show the restored values.
  const [restored, setRestored] = useState(0);
  // What a screen reader hears after undo/redo, until the selection changes.
  const [note, setNote] = useState<{ text: string; selection: ReadonlySet<string> } | null>(null);
  const [tool, setToolState] = useState<Tool>("select");
  const [settings, setSettings] = useState<ToolSettings>(() => initialToolSettings(initialLayout));
  // Item keys with the item tools, seat keys with the seat tools.
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [measure, setMeasure] = useState<Measure | null>(null);
  const { view, setView, toPlan } = usePlanView(initialLayout, svg, "always");
  const [dialog, setDialog] = useState<"template" | "settings" | "buyer" | null>(null);
  const dirty = layout !== savedLayout;
  const mode = seatTools.has(tool) ? "seats" : "items";
  const size = { width: layout.width, height: layout.height };
  const text = (value: Parameters<typeof resolveText>[0]) => resolveText(value, locale, fallback);
  const seatTargets = useMemo(() => (mode === "seats" ? selection : new Set(seatKeysOf(layout, selection))), [mode, selection, layout]);
  // The checks run over the whole plan: while dragging they follow a step behind, so the
  // drag itself stays smooth on big plans. They only feed the side panel and status bar.
  const checked = useDeferredValue(layout);
  const issues = useMemo(() => layoutIssues(checked), [checked]);
  const warnings = useMemo(() => layoutWarnings(checked), [checked]);

  function change(next: Layout, group?: string) {
    setHistory((h) => record(h, next, group ?? null));
  }

  function travel(step: typeof undo) {
    const next = step(history);
    if (next === history) return;
    setHistory(next);
    // Keep only what still exists after the step.
    const keys = new Set([...itemKeys(next.present), ...allSeats(next.present).map((seat) => seat.key)]);
    const kept = new Set([...selection].filter((k) => keys.has(k)));
    setSelection(kept);
    setNote({ text: step === undo ? t("live.undone") : t("live.redone"), selection: kept });
    setRestored((n) => n + 1);
  }

  function setTool(next: Tool) {
    if (next === tool) return;
    // Keep what was selected between the select tools: a row's seats, or the rows of the seats.
    if (next === "seats" && mode === "items") setSelection(new Set(seatKeysOf(layout, selection)));
    else if (next === "select" && mode === "seats") setSelection(new Set(groupsOfSeats(layout, selection)));
    else if (next !== "select" && next !== "seats") setSelection(new Set());
    setMeasure(null);
    setToolState(next);
  }

  // Keys from anywhere on the page, except inside a text field: undo/redo and leaving a tool.
  // The letters that choose a tool work on the canvas only (WCAG 2.1.4), not in a slider.
  const latest = useRef({ travel, setTool, tool });
  useEffect(() => {
    latest.current = { travel, setTool, tool };
  });
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (ownKeys(e.target) || document.querySelector("[role=dialog]")) return;
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (key === "z" || key === "y")) {
        e.preventDefault();
        latest.current.travel(key === "y" || e.shiftKey ? redo : undo);
      } else if (e.key === "Escape" && latest.current.tool !== "select" && latest.current.tool !== "seats") {
        latest.current.setTool("select");
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  /** Stores `next` after the save in flight. Touches no state: it also runs after unmount. */
  function store(next: Layout) {
    const put = async (sent: Layout) => {
      const result = await apiRequest("PUT", "/seating-plans/{id}/layout", {
        params: { id: planId },
        body: { revision: revision.current, layout: sent },
      });
      if (result.ok) revision.current = result.data.revision;
      unanswered.current = !result.ok && result.problem.code === "network_error" ? sent : null;
      return result;
    };
    const done = inFlight.current.then(async () => {
      const lost = unanswered.current;
      if (lost && lost !== next) {
        const again = await put(lost);
        if (!again.ok) return again;
      }
      return put(next);
    });
    inFlight.current = done;
    return done;
  }

  /** Saves the current layout; true when it is stored. */
  async function save() {
    const sending = layout;
    setSaveState("saving");
    const result = await store(sending);
    if (result.ok) {
      setSavedLayout(sending);
      setSavedAt(new Date());
      setSaveState("idle");
    } else setSaveState(result.problem.code === "revision_conflict" ? "conflict" : "error");
    return result.ok;
  }

  // Save by itself shortly after the last change; after a failure, try again later. After a
  // conflict, never: that needs a person.
  useEffect(() => {
    if (!dirty || saveState === "saving" || saveState === "conflict") return;
    const timer = setTimeout(() => void save(), saveState === "error" ? RETRY_DELAY : AUTOSAVE_DELAY);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- save reads the latest state.
  }, [layout, dirty, saveState]);

  // Leaving before the last change is saved asks first; a link within the app (the sidebar) saves
  // first, then goes, so the next page shows the change. After a conflict saving again cannot work:
  // the link asks straight away whether to leave without the changes (as when a save fails).
  useUnsavedGuard(dirty, saveState === "conflict" ? undefined : save);

  const unsaved = useRef({ dirty, saveState, layout });
  useEffect(() => {
    unsaved.current = { dirty, saveState, layout };
  });

  // Back/forward within the app unmounts the editor without asking: send what is left. Then the pages the browser kept
  // are read again, or coming back would open the plan as it was before the saves.
  useEffect(
    () => () => {
      const { dirty, saveState, layout } = unsaved.current;
      const last = dirty && saveState !== "conflict" ? store(layout) : inFlight.current;
      void Promise.resolve(last).then(() => revision.current !== initialRevision && router.refresh());
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on unmount, with the latest values.
    [],
  );

  function add(next: { layout: Layout; keys: string[] }) {
    change(next.layout);
    // The plan grew to fit what was added: show all of it.
    if (next.layout.width !== layout.width || next.layout.height !== layout.height) setView(fullView(next.layout));
    setToolState("select");
    setSelection(new Set(next.keys));
    svg.current?.focus();
  }

  function remove() {
    change(mode === "seats" ? deleteSeats(layout, selection) : deleteItems(layout, selection));
    setSelection(new Set());
  }

  function duplicate() {
    const copy = duplicateItems(layout, selection);
    if (copy.keys.size === 0) return;
    change(copy.layout);
    setSelection(copy.keys);
  }

  function show(target: { item?: string; seat?: string }) {
    if (target.seat) {
      setToolState("seats");
      setSelection(new Set([target.seat]));
      const seat = allSeats(layout).find((s) => s.key === target.seat);
      if (seat) setView((v) => revealPoint(v, seat, 60, size));
    } else if (target.item) {
      setToolState("select");
      setSelection(new Set([target.item]));
      const b = itemBounds(layout, target.item);
      if (b) setView((v) => revealPoint(v, { x: b.x + b.width / 2, y: b.y + b.height / 2 }, 60, size));
    }
    svg.current?.focus();
  }

  const seatCount = useMemo(() => countSeats(layout), [layout]);
  // Only the stage of a new plan: still "empty", so the template is offered.
  const empty = seatCount === 0 && layout.shapes.length === 0;
  const items = layout.sections.flatMap((s) =>
    s.groups.map((g) => ({
      key: g.key,
      label:
        g.kind === "row"
          ? t("rowItem", { label: g.label, count: g.seats.length })
          : t("tableItem", { label: g.label, count: g.seats.length }),
    })),
  );
  const shapeItems = [
    ...(layout.stage ? [{ key: STAGE_KEY, label: t("stageItem") }] : []),
    ...layout.shapes.map((s) => ({
      key: s.key,
      label: s.role === "stage" ? t("stageItem") : t("shapeItem", { label: s.label ? text(s.label) : "" }),
    })),
  ];
  const toggle = (key: string) => {
    // Coming from another tool, the list starts a new selection.
    const next = new Set(tool === "select" ? selection : []);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setToolState("select");
    setSelection(next);
  };
  const resize = (next: Layout) => {
    change(next);
    setView(fullView(next));
  };
  const zoneCounts = useMemo(() => seatsPerZone(layout), [layout]);
  const toolPanel = ["row", "block", "table", "shape", "paint", "measure"].includes(tool);

  return (
    <div className="grid gap-x-4 gap-y-2 lg:h-[calc(100dvh-10.5rem)] lg:min-h-[34rem] lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-[auto_minmax(0,1fr)_auto]">
      {/* Tool bar */}
      <div className="flex flex-wrap items-center gap-2 lg:col-span-2" role="group" aria-label={t("toolbar")}>
        {TOOL_GROUPS.map((group, i) => (
          <div key={i} className="flex gap-0.5 rounded-lg border bg-background p-0.5">
            {group.map(({ tool: id, key, icon: Icon }) => (
              <Button
                key={id}
                type="button"
                size="sm"
                variant={tool === id ? "secondary" : "ghost"}
                aria-pressed={tool === id}
                aria-keyshortcuts={key}
                title={`${toolText(`${id}.title`)} (${key})`}
                className={cn(tool === id && "font-semibold")}
                onClick={() => setTool(id)}
              >
                <Icon />
                <span className="max-xl:sr-only">{toolText(`${id}.title`)}</span>
                <kbd className="rounded border px-1 font-mono text-[10px] text-muted-foreground max-xl:hidden">{key}</kbd>
              </Button>
            ))}
          </div>
        ))}
        <div className="flex gap-0.5 rounded-lg border bg-background p-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("undo")}
            title={t("undo")}
            aria-keyshortcuts="Control+Z Meta+Z"
            disabled={history.past.length === 0}
            onClick={() => travel(undo)}
          >
            <Undo2Icon />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("redo")}
            title={t("redo")}
            aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
            disabled={history.future.length === 0}
            onClick={() => travel(redo)}
          >
            <Redo2Icon />
          </Button>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => setDialog("template")}>
            <LayoutTemplateIcon />
            {t("templateButton")}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setDialog("settings")}>
            <Settings2Icon />
            {t("settingsButton")}
          </Button>
          <Button type="button" size="sm" onClick={() => setDialog("buyer")} disabled={seatCount === 0}>
            <EyeIcon />
            {t("buyerButton")}
          </Button>
        </div>
      </div>

      {/* The plan with rulers */}
      <div className="flex h-[65vh] min-h-0 min-w-0 flex-col gap-2 lg:h-auto">
        {saveState === "conflict" && (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{t("conflict")}</span>
              <Button type="button" size="sm" variant="outline" onClick={() => window.location.reload()}>
                {t("reload")}
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {saveState === "error" && (
          <Alert variant="destructive">
            <AlertDescription>{t("saveErrorRetry")}</AlertDescription>
          </Alert>
        )}
        <EditorCanvas
          svgRef={svg}
          layout={layout}
          view={view}
          setView={setView}
          toPlan={toPlan}
          tool={tool}
          mode={mode}
          selection={selection}
          onSelect={setSelection}
          onTool={setTool}
          settings={settings}
          measure={measure}
          onMeasure={setMeasure}
          locale={locale}
          text={text}
          helpId={helpId}
          empty={empty}
          onChange={change}
          onAdd={add}
          onGestureEnd={() => setHistory(closeGroup)}
          onDelete={remove}
          onDuplicate={duplicate}
          onTemplate={() => setDialog("template")}
        />
      </div>

      {/* Side panel */}
      <aside className="flex min-h-0 flex-col overflow-hidden rounded-lg border bg-card lg:row-span-2" aria-label={t("sidebar")}>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="border-b p-4">
            {toolPanel ? (
              <ToolPanel
                tool={tool}
                layout={layout}
                settings={settings}
                onSettings={setSettings}
                measure={measure}
                text={text}
                onAdd={add}
                onManageZones={() => setDialog("settings")}
              />
            ) : (
              <SelectionPanel
                layout={layout}
                mode={mode}
                selection={selection}
                seatTargets={seatTargets}
                locale={locale}
                text={text}
                restored={restored}
                onChange={change}
                onDuplicate={duplicate}
                onDelete={remove}
                onClear={() => setSelection(new Set())}
                onSelectItems={(keys) => {
                  setToolState("select");
                  setSelection(new Set(keys));
                }}
                onManageZones={() => setDialog("settings")}
              />
            )}
          </div>
          <SidebarSection
            icon={issues.length || warnings.length ? <TriangleAlertIcon /> : <CircleCheckIcon />}
            title={t("check.title")}
            defaultOpen={issues.length > 0}
            badge={<CheckBadge issues={issues.length} warnings={warnings.length} />}
          >
            <CheckPanel layout={checked} issues={issues} warnings={warnings} onShow={show} />
          </SidebarSection>
          <SidebarSection icon={<PaletteIcon />} title={t("zones.title")} badge={<Badge variant="secondary">{layout.zones.length}</Badge>}>
            {layout.zones.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("zones.none")}</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {layout.zones.map((z) => (
                  <li key={z.key} className="flex items-center gap-2">
                    <span className="size-3.5 shrink-0 rounded-full" style={{ background: z.color }} />
                    <span className="flex-1 truncate">{text(z.name) || z.key}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{zoneCounts.get(z.key) ?? 0}</span>
                  </li>
                ))}
              </ul>
            )}
            <Button type="button" size="sm" variant="outline" onClick={() => setDialog("settings")}>
              {t("zones.manage")}
            </Button>
          </SidebarSection>
          <SidebarSection
            icon={<ListIcon />}
            title={t("items")}
            badge={<Badge variant="secondary">{items.length + shapeItems.length}</Badge>}
          >
            {items.length + shapeItems.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("noItems")}</p>
            ) : (
              <ul className="max-h-72 space-y-0.5 overflow-y-auto rounded-md border p-1 text-sm">
                {[...items, ...shapeItems].map((item) => (
                  <li key={item.key}>
                    <label
                      className={cn(
                        "flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-muted",
                        tool === "select" && selection.has(item.key) && "bg-brand-tint",
                      )}
                    >
                      <input type="checkbox" checked={tool === "select" && selection.has(item.key)} onChange={() => toggle(item.key)} />
                      {item.label}
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-muted-foreground">{t("itemsHint")}</p>
          </SidebarSection>
        </div>
      </aside>

      {/* Status bar */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border bg-card px-3 py-1.5 text-xs text-muted-foreground">
        <span>
          {t("status.hall")}{" "}
          <b className="font-medium text-foreground">
            {metres(layout.width)} × {metres(layout.height)}
          </b>
        </span>
        <span className="font-medium text-foreground">{t("status.seats", { count: seatCount })}</span>
        <CheckBadge issues={issues.length} warnings={warnings.length} long />
        <span>{t("status.grid")}</span>
        <span className="ml-auto flex items-center gap-2">
          <span role="status" className={cn(saveState === "error" && "font-medium text-destructive")}>
            {saveState === "saving"
              ? t("saving")
              : saveState === "error"
                ? t("saveError")
                : saveState === "conflict"
                  ? t("notSaved")
                  : dirty
                    ? t("unsaved")
                    : savedAt
                      ? t("savedAt", { time: savedAt })
                      : t("upToDate")}
          </span>
          {dirty && saveState !== "conflict" && (
            <Button type="button" size="xs" variant="ghost" disabled={saveState === "saving"} onClick={save}>
              <SaveIcon />
              {t("saveNow")}
            </Button>
          )}
        </span>
        <p role="status" className="sr-only">
          {note?.selection === selection
            ? note.text
            : selection.size
              ? t(mode === "seats" ? "live.seats" : "live.items", { count: selection.size })
              : ""}
        </p>
        <p id={helpId} className="sr-only">
          {t("help")}
        </p>
      </div>

      <TemplateDialog
        open={dialog === "template"}
        onOpenChange={(open) => setDialog(open ? "template" : null)}
        replacing={!empty}
        onApply={(next) => {
          change(next);
          setView(fullView(next));
          setSelection(new Set());
        }}
      />
      <SettingsDialog
        open={dialog === "settings"}
        onOpenChange={(open) => setDialog(open ? "settings" : null)}
        layout={layout}
        locale={locale}
        text={text}
        restored={restored}
        onChange={change}
        onResize={resize}
        onEditStage={() => {
          setDialog(null);
          setToolState("select");
          setSelection(new Set([STAGE_KEY]));
        }}
      />
      {dialog === "buyer" && (
        <BuyerPreview layout={layout} name={planName} locale={locale} fallback={fallback} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}

/** "2 fouten", "3 waarschuwingen" or "klaar voor gebruik" (long), as a badge. */
function CheckBadge({ issues, warnings, long = false }: { issues: number; warnings: number; long?: boolean }) {
  const t = useTranslations("seatingEditor.status");
  if (issues > 0) return <Badge variant="destructive">{long ? t("issues", { count: issues }) : issues}</Badge>;
  if (warnings > 0)
    return (
      <Badge variant="outline" className="border-warning/60 bg-warning-soft text-warning">
        {long ? t("warnings", { count: warnings }) : warnings}
      </Badge>
    );
  return (
    <Badge variant="outline" className="border-success/40 bg-success-soft text-success">
      {t("ready")}
    </Badge>
  );
}

/** A sidebar section that folds open and shut. */
function SidebarSection({
  icon,
  title,
  badge,
  defaultOpen = false,
  children,
}: {
  icon: ReactNode;
  title: string;
  badge?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details open={defaultOpen} className="group border-b last:border-b-0">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold select-none hover:bg-muted/50 [&::-webkit-details-marker]:hidden [&_svg]:size-4">
        {icon}
        <span>{title}</span>
        {badge}
        <ChevronDownIcon className="ml-auto text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-3 px-4 pb-4">{children}</div>
    </details>
  );
}
