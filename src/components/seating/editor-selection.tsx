"use client";

import {
  ArmchairIcon,
  CircleIcon,
  CopyIcon,
  RectangleHorizontalIcon,
  Rows3Icon,
  ShapesIcon,
  TheaterIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { type LocalizedText } from "@/core/text";
import { type Locale } from "@/core/locale";
import { STAGE_KEY, findGroup, groupsOfSeats } from "@/seating/items";
import { type Group, type Layout } from "@/seating/layout";
import { useMetres } from "./editor-fields";
import { StageInspector, GroupInspector, SeatProperties, ShapeInspector } from "./editor-inspectors";

// ── The selection ───────────────────────────────────────────────────────────────────────────

// The top of the editor's sidebar: what is selected, what can be changed about
// it, and what cannot (and where that is done instead). With nothing selected it explains
// what the current mode is for.

export type Mode = "items" | "seats";

type SelectionProps = {
  layout: Layout;
  mode: Mode;
  selection: ReadonlySet<string>;
  /** The seats the zone and tags apply to: the selected seats, or all seats of the items. */
  seatTargets: ReadonlySet<string>;
  locale: Locale;
  text: (value: LocalizedText) => string;
  /** Changes on undo/redo, so the forms show restored values. */
  restored: number;
  onChange: (layout: Layout, group?: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClear: () => void;
  onSelectItems: (keys: string[]) => void;
  onManageZones: () => void;
};

function Part({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="space-y-3 border-t pt-4">
      {title && <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h3>}
      {children}
    </div>
  );
}

function Header({ icon, title, subtitle, onClear }: { icon: ReactNode; title: string; subtitle: string; onClear: () => void }) {
  const t = useTranslations("seatingEditor.selection");
  return (
    <div className="flex items-start gap-3">
      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-brand-tint text-brand-dark [&_svg]:size-4">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="truncate font-semibold">{title}</h2>
        <p className="text-xs text-muted-foreground">{subtitle}</p>
      </div>
      <Button type="button" size="icon-sm" variant="ghost" aria-label={t("clear")} title={t("clear")} onClick={onClear}>
        <XIcon />
      </Button>
    </div>
  );
}

const groupIcon = (g: Group) =>
  g.kind === "row" ? <Rows3Icon /> : g.shape.type === "round" ? <CircleIcon /> : <RectangleHorizontalIcon />;

export function SelectionPanel(props: SelectionProps) {
  const metres = useMetres();
  const { layout, mode, selection, seatTargets, locale, text, restored, onChange } = props;
  const t = useTranslations("seatingEditor.selection");

  if (selection.size === 0) {
    const intro = mode === "items" ? "itemsIntro" : "seatsIntro";
    return (
      <div className="space-y-2">
        <h2 className="flex items-center gap-2 font-semibold">
          {mode === "items" ? <Rows3Icon className="size-4" /> : <ArmchairIcon className="size-4" />}
          {t(`${intro}.title`)}
        </h2>
        <p className="text-sm text-muted-foreground">{t(`${intro}.text`)}</p>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {(["1", "2", "3", "4"] as const).map((n) => (
            <li key={n}>{t(`${intro}.tips.${n}`)}</li>
          ))}
        </ul>
      </div>
    );
  }

  const groupName = (g: Group) => (g.kind === "row" ? t("row", { label: g.label }) : t("table", { label: g.label }));
  const actions = (
    <Part>
      <div className="flex gap-2">
        {mode === "items" && (
          <Button type="button" size="sm" variant="outline" className="flex-1" onClick={props.onDuplicate} title={t("duplicateKeys")}>
            <CopyIcon />
            {t("duplicate")}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="flex-1 text-destructive hover:text-destructive"
          onClick={props.onDelete}
          title={t("deleteKeys")}
        >
          <Trash2Icon />
          {t("delete")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t("moveHint")}</p>
    </Part>
  );
  const seats = seatTargets.size > 0 && (
    <Part title={mode === "seats" ? t("seatsTitle") : t("seatsOfItems", { count: seatTargets.size })}>
      <SeatProperties layout={layout} seatKeys={seatTargets} text={text} onChange={onChange} />
      <Button type="button" size="sm" variant="link" className="h-auto p-0" onClick={props.onManageZones}>
        {t("manageZones")}
      </Button>
    </Part>
  );

  if (mode === "seats") {
    const groups = groupsOfSeats(layout, selection)
      .map((k) => findGroup(layout, k))
      .filter((g): g is Group => !!g);
    const only = selection.size === 1 ? groups[0]?.seats.find((s) => selection.has(s.key)) : undefined;
    const where =
      groups.length <= 2 ? groups.map(groupName).join(", ") : t("manyGroups", { first: groupName(groups[0]!), count: groups.length - 1 });
    return (
      <div className="space-y-4">
        <Header
          icon={<ArmchairIcon />}
          title={only ? t("seat", { label: only.label }) : t("seats", { count: selection.size })}
          subtitle={where}
          onClear={props.onClear}
        />
        {seats}
        <Part title={t("namesTitle")}>
          <p className="text-sm text-muted-foreground">{t("namesInItems")}</p>
          <Button type="button" size="sm" variant="secondary" onClick={() => props.onSelectItems(groups.map((g) => g.key))}>
            {groups.length === 1 ? t("selectGroup", { name: groupName(groups[0]!) }) : t("selectGroups", { count: groups.length })}
          </Button>
        </Part>
        {actions}
      </div>
    );
  }

  const keys = [...selection];
  const group = keys.length === 1 ? findGroup(layout, keys[0]!) : undefined;
  const shape = keys.length === 1 ? layout.shapes.find((s) => s.key === keys[0]) : undefined;

  if (keys.length === 1 && keys[0] === STAGE_KEY && layout.stage) {
    return (
      <div className="space-y-4">
        <Header
          icon={<TheaterIcon />}
          title={t("stageTitle")}
          subtitle={t("stageSubtitle", { width: metres(layout.stage.width), depth: metres(layout.stage.depth) })}
          onClear={props.onClear}
        />
        <Part>
          <StageInspector layout={layout} onChange={onChange} />
        </Part>
        {actions}
      </div>
    );
  }

  if (group) {
    return (
      <div className="space-y-4">
        <Header
          icon={groupIcon(group)}
          title={groupName(group)}
          subtitle={t("groupSubtitle", { count: group.seats.length })}
          onClear={props.onClear}
        />
        <Part title={group.kind === "row" ? t("rowTitle") : t("tableTitle")}>
          <GroupInspector key={`${group.key}:${restored}`} layout={layout} group={group} onChange={onChange} />
        </Part>
        {seats}
        {actions}
      </div>
    );
  }
  if (shape) {
    const name = shape.role === "stage" ? t("stage") : shape.label ? text(shape.label) || t("shape") : t("shape");
    return (
      <div className="space-y-4">
        <Header icon={<ShapesIcon />} title={name} subtitle={t("shapeSubtitle")} onClear={props.onClear} />
        <Part title={t("shapeTitle")}>
          <ShapeInspector key={`${shape.key}:${restored}`} layout={layout} shape={shape} locale={locale} onChange={onChange} />
        </Part>
        {actions}
      </div>
    );
  }

  const groups = keys.map((k) => findGroup(layout, k)).filter((g): g is Group => !!g);
  const rows = groups.filter((g) => g.kind === "row").length;
  const tables = groups.length - rows;
  const shapes = keys.length - groups.length;
  const parts = [
    rows && t("rows", { count: rows }),
    tables && t("tables", { count: tables }),
    shapes && t("shapes", { count: shapes }),
  ].filter(Boolean);
  return (
    <div className="space-y-4">
      <Header icon={<ShapesIcon />} title={t("items", { count: keys.length })} subtitle={parts.join(", ")} onClear={props.onClear} />
      <p className="text-sm text-muted-foreground">{t("pickOne")}</p>
      {seats}
      {actions}
    </div>
  );
}
