"use client";

import {
  ArmchairIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleXIcon,
  ClockIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { CancelPerformanceDialog } from "./cancel-performance";
import { ConfirmDialog, DataTable, type Fail, FormDialog, IconButton, type Run, useConfirm } from "@/components/dashboard/crud";
import { Section } from "@/components/dashboard/page-parts";
import { PlanPreview } from "@/components/seating/plan-drawing";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { MAX_TIME_SLOTS, performanceTimesError, slotDays, timeSlots } from "@/core/events";
import { MAX_TITLE_LENGTH, ROUTES } from "@/core/constants";
import { resolveText } from "@/core/text";
import { orderLocales, LOCALE_NAMES, type Locale } from "@/core/locale";
import { DAY_RANGE, nextDay, zonedParts, zonedTime } from "@/core/time";
import { apiRequest } from "@/lib/api-client";
import { errorId, invalidProps, localizedFields, useApiAction } from "@/lib/forms";
import type { Performance, PlanChoice } from "@/modules/events";
import { type Layout } from "@/seating/layout";

type VenueChoice = { id: string; name: string; defaultCapacity: number | null; plans: PlanChoice[] };

type Context = {
  eventId: string;
  isDraft: boolean;
  /** The plan the event's performances in a venue already have: a new one there gets it too. */
  planByVenue: ReadonlyMap<string, string>;
  venues: VenueChoice[];
  locales: readonly Locale[];
  defaultLocale: Locale;
  timeZone: string;
};

/** The field each error belongs to (the keys of `id()` in the fields), with the body fields of the API. */
const errorFields = (ordered: Locale[]) => ({
  performance_exists: "time",
  performance_times: "doorsTime",
  venue_invalid: "venue",
  seating_plan_invalid: "plan",
  seating_plan_other_venue: "plan",
  seating_plan_not_ready: "plan",
  performance_places_sold: "plan",
  capacity_below_taken: "capacity",
  capacity_with_plan: "plan",
  capacity_required: "capacity",
  startsAt: "time",
  doorsOpenAt: "doorsTime",
  endsAt: "endTime",
  venueId: "venue",
  seatingPlanId: "plan",
  capacity: "capacity",
  ...Object.fromEntries(ordered.map((l) => [`label.${l}`, `label-${l}`])),
});

/**
 * Reads the form and saves it as a new performance, or as changes to `performance`. Day and
 * times are on the organization's clocks; an end before the start means after midnight.
 */
async function save(
  performance: Performance | undefined,
  context: Context,
  t: ReturnType<typeof useTranslations>,
  form: FormData,
  run: Run,
  fail: Fail,
) {
  const { timeZone } = context;
  const value = (name: string) => String(form.get(name) ?? "").trim();
  const day = value("day");
  const startsAt = zonedTime(day, value("time"), timeZone);
  const at = (time: string) => (time ? zonedTime(day, time, timeZone) : null);
  let endsAt = at(value("endTime"));
  if (endsAt && endsAt <= startsAt) endsAt = zonedTime(nextDay(day), value("endTime"), timeZone);
  const doorsOpenAt = at(value("doorsTime"));
  // An end before the start is the next day (above); doors after the start are a typo.
  if (performanceTimesError({ startsAt, endsAt, doorsOpenAt })) {
    fail(t("doorsAfterStart"), "doorsTime");
    return false;
  }
  const body = {
    startsAt: startsAt.toISOString(),
    doorsOpenAt: doorsOpenAt?.toISOString() ?? null,
    endsAt: endsAt?.toISOString() ?? null,
    venueId: value("venue") || null,
    capacity: value("capacity") ? Number(value("capacity")) : null,
    seatingPlanId: value("plan") || null,
    label: localizedFields(orderLocales(context), (l) => value(`label-${l}`)),
  };
  return run(() =>
    performance
      ? apiRequest("PATCH", "/performances/{id}", {
          params: { id: performance.id },
          body: { ...body, tellBuyers: form.get("tellBuyers") !== null },
        })
      : apiRequest("POST", "/events/{id}/performances", { params: { id: context.eventId }, body }),
  );
}

/**
 * The fields of a performance; `performance` fills them in when editing. Remounted on every
 * open, so the venue, plan and capacity start afresh.
 */
function PerformanceFields({
  performance,
  context,
  errorFor,
}: {
  performance?: Performance;
  context: Context;
  errorFor: (field: string) => string | null;
}) {
  const t = useTranslations("events.performance");
  const { venues, defaultLocale, timeZone, isDraft, planByVenue } = context;
  const ordered = orderLocales(context);
  const start = performance ? zonedParts(performance.startsAt, timeZone) : null;
  /** What the venue, plan and capacity fields start with. */
  function initialChoice() {
    const venueId = performance?.venueId ?? (venues.length === 1 ? venues[0]!.id : "");
    const planId = performance ? (performance.seatingPlanId ?? "") : (planByVenue.get(venueId) ?? "");
    const capacity = String(
      performance ? (performance.capacity ?? "") : planId ? "" : (venues.find((v) => v.id === venueId)?.defaultCapacity ?? ""),
    );
    return { venueId, planId, capacity };
  }
  const [day, setDay] = useState(start?.day ?? "");
  const [time, setTime] = useState(start?.time ?? "20:00");
  const [venueId, setVenueId] = useState(() => initialChoice().venueId);
  const [planId, setPlanId] = useState(() => initialChoice().planId);
  const [capacity, setCapacity] = useState(() => initialChoice().capacity);
  const [unlimited, setUnlimited] = useState(!!performance && performance.capacity === null && !performance.seatingPlanId);
  // Frozen when the event was published: the seats being sold come from that copy.
  const frozen = !!performance?.seatingPlanVersionId;
  const moved = !!start && !isDraft && (day !== start.day || time !== start.time || (venueId || null) !== performance!.venueId);
  const plans = venues.find((v) => v.id === venueId)?.plans ?? [];
  const plan = plans.find((p) => p.id === planId);
  const id = (field: string) => `perf-${performance?.id ?? "new"}-${field}`;
  const invalid = (field: string) => invalidProps(id(field), errorFor(field));
  const fieldError = (field: string) => <FieldError id={errorId(id(field))}>{errorFor(field)}</FieldError>;

  function chooseVenue(next: string) {
    setVenueId(next);
    // A plan belongs to its venue; a new performance takes the plan the others there have.
    const nextPlan = performance ? "" : (planByVenue.get(next) ?? "");
    setPlanId(nextPlan);
    // Take the venue's default, unless a capacity was already typed (or there is a plan).
    const fallback = venues.find((v) => v.id === next)?.defaultCapacity;
    if (!capacity && fallback && !nextPlan) setCapacity(String(fallback));
  }

  function choosePlan(next: string) {
    setPlanId(next);
    // The venue's capacity would count the seats twice: clear it when it was filled in for us.
    const fallback = venues.find((v) => v.id === venueId)?.defaultCapacity;
    if (next && fallback && capacity === String(fallback)) setCapacity("");
  }

  return (
    <FieldGroup>
      {performance && !isDraft && (
        <Alert>
          <AlertDescription>{t("publishedWarning")}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
        <Field>
          <FieldLabel htmlFor={id("day")}>{t("day")}</FieldLabel>
          <Input
            id={id("day")}
            name="day"
            type="date"
            {...DAY_RANGE}
            value={day}
            onChange={(e) => setDay(e.target.value)}
            required
            autoFocus
          />
        </Field>
        <Field data-invalid={!!errorFor("time") || undefined}>
          <FieldLabel htmlFor={id("time")}>{t("time")}</FieldLabel>
          <Input
            id={id("time")}
            name="time"
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            required
            {...invalid("time")}
          />
        </Field>
      </div>
      {fieldError("time")}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={!!errorFor("doorsTime") || undefined}>
          <FieldLabel htmlFor={id("doorsTime")}>{t("doors")}</FieldLabel>
          <Input
            id={id("doorsTime")}
            name="doorsTime"
            type="time"
            defaultValue={performance?.doorsOpenAt ? zonedParts(performance.doorsOpenAt, timeZone).time : ""}
            {...invalid("doorsTime")}
          />
        </Field>
        <Field data-invalid={!!errorFor("endTime") || undefined}>
          <FieldLabel htmlFor={id("endTime")}>{t("end")}</FieldLabel>
          <Input
            id={id("endTime")}
            name="endTime"
            type="time"
            defaultValue={performance?.endsAt ? zonedParts(performance.endsAt, timeZone).time : ""}
            required={performance?.timeSlot}
            {...invalid("endTime")}
          />
        </Field>
      </div>
      {fieldError("doorsTime")}
      {fieldError("endTime")}
      <FieldDescription>{t("timesHint")}</FieldDescription>
      <Field data-invalid={!!errorFor("venue") || undefined}>
        <FieldLabel htmlFor={id("venue")}>{t("venue")}</FieldLabel>
        <NativeSelect id={id("venue")} name="venue" value={venueId} onChange={(e) => chooseVenue(e.target.value)} {...invalid("venue")}>
          <option value="">{t("noVenue")}</option>
          {/* An archived venue is not a choice anymore, but stays while selected. */}
          {venueId && !venues.some((v) => v.id === venueId) && <option value={venueId}>{t("archivedVenue")}</option>}
          {venues.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </NativeSelect>
        {fieldError("venue")}
      </Field>
      {(plans.length > 0 || planId) && (
        <Field data-invalid={!!errorFor("plan") || undefined}>
          <FieldLabel htmlFor={id("plan")}>{t("plan")}</FieldLabel>
          <NativeSelect id={id("plan")} name="plan" value={planId} onChange={(e) => choosePlan(e.target.value)} {...invalid("plan")}>
            <option value="">{t("noPlan")}</option>
            {planId && !plan && <option value={planId}>{t("otherPlan")}</option>}
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {t("planOption", { name: p.name, count: p.seatCount })}
                {p.ready ? "" : ` – ${t("planNotReady")}`}
              </option>
            ))}
          </NativeSelect>
          {fieldError("plan")}
          {plan && <ChosenPlanPreview key={plan.id} planId={plan.id} locale={defaultLocale} />}
          <FieldDescription>{frozen ? t("planFrozen") : plan && !plan.ready ? t("planNotReadyHint") : t("planHint")}</FieldDescription>
        </Field>
      )}
      {/* Free places next to a seating plan (standing places, design doc 03) are not sold yet, online nor at the box office:
          the field would promise them, so it is only there without a plan. Saving with a plan sends no capacity. */}
      {!planId && (
        <>
          <div className="grid gap-4 sm:grid-cols-[8rem_1fr] sm:items-end">
            <Field data-invalid={!!errorFor("capacity") || undefined}>
              <FieldLabel htmlFor={id("capacity")}>{t("capacity")}</FieldLabel>
              <Input
                id={id("capacity")}
                name="capacity"
                type="number"
                min={1}
                max={100000}
                value={unlimited ? "" : capacity}
                disabled={unlimited}
                required
                onChange={(e) => setCapacity(e.target.value)}
                {...invalid("capacity")}
              />
            </Field>
            <label className="flex items-center gap-2 text-sm sm:pb-2">
              <input type="checkbox" className="size-4" checked={unlimited} onChange={(e) => setUnlimited(e.target.checked)} />
              {t("unlimitedPlaces")}
            </label>
          </div>
          <FieldDescription>{t("capacityHint")}</FieldDescription>
          {fieldError("capacity")}
        </>
      )}
      {ordered.map((l) => (
        <Field key={l} data-invalid={!!errorFor(`label-${l}`) || undefined}>
          <FieldLabel htmlFor={id(`label-${l}`)}>{t("label", { language: LOCALE_NAMES[l] })}</FieldLabel>
          <Input
            id={id(`label-${l}`)}
            name={`label-${l}`}
            lang={l}
            defaultValue={performance?.label[l] ?? ""}
            placeholder={l === defaultLocale ? t("labelPlaceholder") : undefined}
            maxLength={MAX_TITLE_LENGTH}
            {...invalid(`label-${l}`)}
          />
          {fieldError(`label-${l}`)}
        </Field>
      ))}
      {moved && <TellBuyers performanceId={performance!.id} />}
    </FieldGroup>
  );
}

/** Whether the buyers get a mail about the change: on by default, with how many there are. */
function TellBuyers({ performanceId }: { performanceId: string }) {
  const t = useTranslations("events.performance");
  const [buyers, setBuyers] = useState<{ orders: number; withoutEmail: number } | null>(null);
  useEffect(() => {
    let current = true;
    void apiRequest("GET", "/performances/{id}/buyers", { params: { id: performanceId } }).then((answer) => {
      if (current && answer.ok) setBuyers(answer.data);
    });
    return () => {
      current = false;
    };
  }, [performanceId]);
  return (
    <div role="status" className="space-y-2 text-sm">
      {buyers?.orders === 0 ? (
        <p>{t("tellNobody")}</p>
      ) : (
        <label className="flex items-start gap-2">
          <input type="checkbox" name="tellBuyers" defaultChecked className="mt-0.5 size-4" />
          <span>{buyers ? t("tellBuyers", { count: buyers.orders }) : t("tellBuyersUncounted")}</span>
        </label>
      )}
      {!!buyers?.withoutEmail && <p>{t("tellYourself", { count: buyers.withoutEmail })}</p>}
    </div>
  );
}

/** Reads the form and makes the slots of a day, or of several days alike. */
async function saveSlots(context: Context, invalid: string, form: FormData, run: Run, fail: Fail) {
  const value = (name: string) => String(form.get(name) ?? "").trim();
  const times = {
    day: value("day"),
    lastDay: value("lastDay") || value("day"),
    from: value("from"),
    until: value("until"),
    minutes: Number(value("minutes")),
  };
  if (!timeSlots(times, context.timeZone)) {
    fail(invalid, "until");
    return false;
  }
  const body = { ...times, venueId: value("venue") || null, capacity: value("capacity") ? Number(value("capacity")) : null };
  return run(() => apiRequest("POST", "/events/{id}/time-slots", { params: { id: context.eventId }, body }));
}

function SlotFields({ context, errorFor }: { context: Context; errorFor: (field: string) => string | null }) {
  const t = useTranslations("events.performance");
  const { venues, timeZone } = context;
  const [times, setTimes] = useState({ day: "", lastDay: "", from: "10:00", until: "17:00", minutes: "60" });
  const id = (field: string) => `slots-${field}`;
  const count = times.day
    ? timeSlots({ ...times, lastDay: times.lastDay || times.day, minutes: Number(times.minutes) }, timeZone)?.length
    : undefined;
  const field = (name: keyof typeof times, props: React.ComponentProps<typeof Input>) => (
    <Field>
      <FieldLabel htmlFor={id(name)}>{t(`slots.${name}`)}</FieldLabel>
      <Input
        id={id(name)}
        name={name}
        value={times[name]}
        onChange={(e) => setTimes({ ...times, [name]: e.target.value })}
        {...props}
        {...(name === "until" && invalidProps(id("until"), errorFor("until")))}
      />
    </Field>
  );
  return (
    <FieldGroup>
      <div className="grid gap-4 sm:grid-cols-2">
        {field("day", { type: "date", ...DAY_RANGE, required: true, autoFocus: true })}
        {field("lastDay", { type: "date", ...DAY_RANGE, min: times.day || DAY_RANGE.min })}
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {field("from", { type: "time", required: true })}
        {field("until", { type: "time", required: true })}
        {field("minutes", { type: "number", min: 5, max: 1440, required: true })}
      </div>
      <FieldError id={errorId(id("until"))}>{errorFor("until")}</FieldError>
      <p role="status" className="text-sm font-medium">
        {count ? t("slots.count", { count }) : t("slots.none", { max: MAX_TIME_SLOTS })}
      </p>
      <Field>
        <FieldLabel htmlFor={id("capacity")}>{t("slots.capacity")}</FieldLabel>
        <Input id={id("capacity")} name="capacity" type="number" min={1} max={100000} className="w-28" />
        <FieldDescription>{t("slots.capacityHint")}</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={id("venue")}>{t("venue")}</FieldLabel>
        <NativeSelect id={id("venue")} name="venue" defaultValue={venues.length === 1 ? venues[0]!.id : ""}>
          <option value="">{t("noVenue")}</option>
          {venues.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
    </FieldGroup>
  );
}

/** A row of the list: a date, or a day with time slots (`slots`) that opens to show them. */
type DateRow = { p: Performance; slots: Performance[] | null };

export function PerformanceList({
  eventSlug,
  performances,
  canRefund,
  ...context
}: {
  eventSlug: string;
  performances: Performance[];
  /** The staff member may pay money back when cancelling a date. */
  canRefund: boolean;
} & Omit<Context, "planByVenue">) {
  const { isDraft, venues, defaultLocale } = context;
  const t = useTranslations("events.performance");
  const format = useFormatter();
  const router = useRouter();
  const restore = useApiAction();
  const setStatus = (p: Performance, status: "scheduled" | "cancelled") =>
    apiRequest("PATCH", "/performances/{id}", { params: { id: p.id }, body: { status } });
  const [cancelling, setCancelling] = useState<Performance | null>(null);
  const drop = async (p: Performance) => {
    const result = await apiRequest("DELETE", "/performances/{id}", { params: { id: p.id } });
    return !result.ok && result.problem.code === "performance_not_found" ? { ok: true as const, data: undefined } : result;
  };
  /** One date, or all the slots of a day. */
  const remove = useConfirm(async (dates: Performance[]) => {
    // Trying again after one was refused: those before it are gone already.
    let result: Awaited<ReturnType<typeof drop>> = { ok: true, data: undefined };
    let gone = 0;
    for (const p of dates) {
      result = await drop(p);
      if (!result.ok) break;
      gone++;
    }
    // Some went before it stopped: the list shows what is left (a success refreshes it by itself).
    if (!result.ok && gone > 0) router.refresh();
    return result;
  });
  // The days with time slots that are open, by their first slot.
  const [openDays, setOpenDays] = useState<ReadonlySet<string>>(new Set());
  // The performance stays set while the dialog closes, so its fields do not empty out on the way.
  const [editing, setEditing] = useState<Performance>();
  const [editOpen, setEditOpen] = useState(false);
  const focusAfterAction = useRef<HTMLDivElement>(null);
  const venueName = new Map(venues.map((v) => [v.id, v.name]));
  const when = (p: Performance) =>
    format.dateTime(p.startsAt, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const dayOf = (p: Performance) => format.dateTime(p.startsAt, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const rows = slotDays(performances, context.timeZone).flatMap((slots): DateRow[] => {
    const [p] = slots as [Performance];
    if (slots.length === 1) return [{ p, slots: null }];
    return [{ p, slots }, ...(openDays.has(p.id) ? slots.map((slot) => ({ p: slot, slots: null })) : [])];
  });
  // A new performance in a venue takes the plan the others there have (the first by date).
  const planByVenue = new Map<string, string>();
  for (const p of performances)
    if (p.venueId && p.seatingPlanId && !planByVenue.has(p.venueId)) planByVenue.set(p.venueId, p.seatingPlanId);
  const fullContext: Context = { ...context, planByVenue };
  const seatCount = new Map(venues.flatMap((v) => v.plans.map((plan) => [plan.id, plan.seatCount] as const)));
  /** Seats of the plan (as it is now; once published the frozen copy is sold), or the free places without a plan. */
  const places = (p: Performance) =>
    p.seatingPlanId ? t("planSeats", { count: seatCount.get(p.seatingPlanId) ?? 0 }) : (p.capacity ?? t("unlimited"));
  const fields = errorFields(orderLocales(fullContext));

  return (
    <Section title={t("title")} description={t("sectionDescription")}>
      <div ref={focusAfterAction} tabIndex={-1} className="space-y-4 outline-none">
        {restore.error && (
          <Alert variant="destructive">
            <AlertDescription>{restore.error}</AlertDescription>
          </Alert>
        )}
        <DataTable
          rows={rows}
          rowKey={({ p, slots }) => (slots ? `day-${p.id}` : p.id)}
          caption={t("title")}
          empty={<p className="text-muted-foreground">{t("empty")}</p>}
          columns={[
            {
              head: t("when"),
              className: "tabular-nums",
              cell: ({ p, slots }) => {
                if (slots) {
                  const open = openDays.has(p.id);
                  return (
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setOpenDays(new Set(open ? [...openDays].filter((d) => d !== p.id) : [...openDays, p.id]))}
                      className="flex items-center gap-1 underline-offset-4 hover:underline"
                    >
                      {open ? <ChevronDownIcon aria-hidden className="size-4" /> : <ChevronRightIcon aria-hidden className="size-4" />}
                      {dayOf(p)}
                      <span className="font-normal text-muted-foreground"> · {t("slots.count", { count: slots.length })}</span>
                    </button>
                  );
                }
                const label = resolveText(p.label, defaultLocale, defaultLocale);
                return (
                  <>
                    {when(p)}
                    {label && (
                      <Badge variant="outline" className="ml-2">
                        {label}
                      </Badge>
                    )}
                    {p.status === "cancelled" && (
                      <Badge variant="destructive" className="ml-2">
                        {t("cancelled")}
                      </Badge>
                    )}
                  </>
                );
              },
            },
            {
              head: t("venue"),
              cell: ({ p }) =>
                p.venueId ? (venueName.get(p.venueId) ?? t("archivedVenue")) : <span className="text-muted-foreground">–</span>,
            },
            { head: t("capacity"), className: "w-32 text-right tabular-nums", cell: ({ p, slots }) => (slots ? null : places(p)) },
            {
              head: <span className="sr-only">{t("actions")}</span>,
              className: "w-36 text-right",
              cell: ({ p, slots }) =>
                slots ? (
                  isDraft && (
                    <IconButton icon={<Trash2Icon />} label={t("slots.deleteDay")} subject={dayOf(p)} onClick={() => remove.ask(slots)} />
                  )
                ) : (
                  <div className="flex justify-end gap-1">
                    {p.seatingPlanId && (
                      <Link
                        href={ROUTES.eventDateSeats(eventSlug, p.slug)}
                        className={buttonVariants({ variant: "ghost", size: "icon" })}
                        aria-label={`${t("seats")}: ${when(p)}`}
                        title={t("seats")}
                      >
                        <ArmchairIcon />
                      </Link>
                    )}
                    <IconButton
                      icon={<PencilIcon />}
                      label={t("edit")}
                      subject={when(p)}
                      onClick={() => {
                        setEditing(p);
                        setEditOpen(true);
                      }}
                    />
                    {!isDraft && p.status === "scheduled" && (
                      <IconButton
                        icon={<CircleXIcon />}
                        label={t("cancelPerformance")}
                        subject={when(p)}
                        onClick={() => setCancelling(p)}
                      />
                    )}
                    {!isDraft && p.status === "cancelled" && (
                      <>
                        {/* Cancelling that was interrupted, or an order that could not be cancelled then: go on. */}
                        <IconButton
                          icon={<CircleXIcon />}
                          label={t("cancelRemaining")}
                          subject={when(p)}
                          onClick={() => setCancelling(p)}
                        />
                        <IconButton
                          icon={<RotateCcwIcon />}
                          label={t("restore")}
                          subject={when(p)}
                          pending={restore.pending}
                          onClick={() => void restore.run(() => setStatus(p, "scheduled"))}
                        />
                      </>
                    )}
                    {isDraft && <IconButton icon={<Trash2Icon />} label={t("delete")} subject={when(p)} onClick={() => remove.ask([p])} />}
                  </div>
                ),
            },
          ]}
        />
        <FormDialog
          trigger={
            <Button variant="outline">
              <PlusIcon />
              {t("add")}
            </Button>
          }
          className="max-h-[90svh] overflow-y-auto"
          title={t("createTitle")}
          description={t("description")}
          submitLabel={t("save")}
          fields={fields}
          onSubmit={(form, run, fail) => save(undefined, fullContext, t, form, run, fail)}
        >
          {({ errorFor }) => <PerformanceFields context={fullContext} errorFor={errorFor} />}
        </FormDialog>{" "}
        <FormDialog
          trigger={
            <Button variant="outline">
              <ClockIcon />
              {t("slots.add")}
            </Button>
          }
          className="max-h-[90svh] overflow-y-auto"
          title={t("slots.title")}
          description={t("slots.description")}
          submitLabel={t("slots.save")}
          fields={{ time_slots_invalid: "until", performance_exists: "until" }}
          onSubmit={(form, run, fail) => saveSlots(fullContext, t("slots.invalid", { max: MAX_TIME_SLOTS }), form, run, fail)}
        >
          {({ errorFor }) => <SlotFields context={fullContext} errorFor={errorFor} />}
        </FormDialog>
      </div>

      <FormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        className="max-h-[90svh] overflow-y-auto"
        title={t("editTitle")}
        description={t("description")}
        submitLabel={t("save")}
        fields={fields}
        onSubmit={(form, run, fail) => save(editing, fullContext, t, form, run, fail)}
      >
        {({ errorFor }) => <PerformanceFields performance={editing} context={fullContext} errorFor={errorFor} />}
      </FormDialog>

      <CancelPerformanceDialog
        performanceId={cancelling?.id ?? null}
        when={cancelling ? when(cancelling) : ""}
        eventSlug={eventSlug}
        canRefund={canRefund}
        onClose={() => setCancelling(null)}
      />
      <ConfirmDialog
        {...remove.props}
        title={
          remove.target && remove.target.length > 1
            ? t("slots.deleteTitle", { count: remove.target.length, day: dayOf(remove.target[0]!) })
            : t("deleteTitle", { when: remove.target ? when(remove.target[0]!) : "" })
        }
        description={t("deleteDescription")}
        confirmLabel={t("delete")}
        returnFocus={focusAfterAction}
      />
    </Section>
  );
}

/**
 * The drawing of the chosen plan, loaded when it is chosen: the event page does not send
 * every plan of every venue along. Without it (an error) the dialog works just the same.
 */
function ChosenPlanPreview({ planId, locale }: { planId: string; locale: Locale }) {
  const [layout, setLayout] = useState<Layout | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    void apiRequest("GET", "/seating-plans/{id}/preview", { params: { id: planId } }).then((result) => {
      if (!current) return;
      if (result.ok) setLayout(result.data.layout);
      else setFailed(true);
    });
    return () => {
      current = false;
    };
  }, [planId]);

  if (failed) return null;
  if (!layout) return <Skeleton className="h-40 w-full" />;
  return <PlanPreview layout={layout} locale={locale} fallback={locale} />;
}
