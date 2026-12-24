import { and, asc, count, desc, eq, inArray, isNull, max, min, ne, sql } from "drizzle-orm";
import { getRegional } from "@/modules/organization";
import { canTransition, checkPublish, type EventStatus, type EventVisibility, type PublishCheck } from "@/core/events";
import { type LocalizedText, resolveText, slugify, uniqueSlug } from "@/core/text";
import { LOCALES, type Locale } from "@/core/locale";
import { isEmptyRichText, richTextFileIds, sanitizeRichText, type RichDoc } from "@/core/rich-text";
import { ADVISORY_LOCKS, advisoryLock, db, one, type Reader, type Tx, withPgErrors } from "@/db";
import { event, eventSlug, file, performance } from "@/db/schema";
import { toFileView, type FileView } from "@/modules/files/view";
import { freezePerformances, outdatedVersions, plansReady, type EventZone, zonesOf } from "./seating";
import { performancesHaveOrders } from "./sales";
import { copyTicketTypes, listTicketTypes, type TicketType } from "./ticket-types";
import { DomainError } from "@/core/errors";
import { recordAudit, recordChange } from "@/modules/audit";
import { type Actor } from "@/core/audit";
import { lockEvent } from "./locks";
import { defaultProvider } from "@/modules/payments/registry";

// Events (design doc 03 §event; pages /dashboard/tickets/events): the types the event modules share, reading,
// creating, changing and deleting an event, and publishing it (the checklist run again inside
// the transaction, and freezing the seating plans). Input is validated by the API; this module
// keeps the rules: slugs unique over current and earlier slugs, old slugs kept for redirects,
// only drafts can be deleted. Performances: ./performances.ts; the way in: ./index.ts.

// ---------- Types and shared parts ----------

export type EventSummary = {
  id: string;
  slug: string;
  title: LocalizedText;
  status: EventStatus;
  seasonId: string | null;
  performanceCount: number;
  firstStartsAt: Date | null;
  lastStartsAt: Date | null;
};

export type Performance = {
  id: string;
  slug: string;
  startsAt: Date;
  endsAt: Date | null;
  doorsOpenAt: Date | null;
  venueId: string | null;
  capacity: number | null;
  /** Numbered seats: the chosen plan, and its frozen copy once the event is published. */
  seatingPlanId: string | null;
  seatingPlanVersionId: string | null;
  label: LocalizedText;
  status: "scheduled" | "cancelled";
};

export type EventDetail = {
  id: string;
  slug: string;
  title: LocalizedText;
  subtitle: LocalizedText;
  /** Per language; a language without description falls back to the default one. */
  description: Description;
  /** The uploaded images the description shows, by file id. */
  descriptionImages: Record<string, FileView>;
  /** Main image (16:9), on the event page and when shared. */
  image: FileView | null;
  status: EventStatus;
  publishedAt: Date | null;
  visibility: EventVisibility;
  /** "No single seats" (design doc 05 §4): buyers may not leave one seat alone, when there is a better choice. */
  preventSingleSeats: boolean;
  seasonId: string | null;
  duplicatedFromEventId: string | null;
  performances: Performance[];
  ticketTypes: TicketType[];
  /** The seating zones of its performances' plans: where ticket types can differ in price. */
  zones: EventZone[];
  /** It has a name card design (design doc 05 §7): its dates can print name cards. */
  hasNameCard: boolean;
};

export type { EventZone };

export type Description = Partial<Record<Locale, RichDoc>>;

export type EventPatch = {
  title?: LocalizedText;
  subtitle?: LocalizedText;
  /** Per language, TipTap JSON as the editor sends it; cleaned here. Null clears a language. */
  description?: Partial<Record<Locale, unknown>>;
  /** An upload with purpose "image"; null removes it. */
  imageFileId?: string | null;
  slug?: string;
  seasonId?: string | null;
  visibility?: EventVisibility;
  preventSingleSeats?: boolean;
};

export type PerformanceInput = {
  startsAt: Date;
  endsAt?: Date | null;
  doorsOpenAt?: Date | null;
  venueId?: string | null;
  /** Undefined = the venue's default capacity (none with a seating plan). */
  capacity?: number | null;
  /**
   * A seating plan of the venue (numbered seats); null = none. Undefined on a new
   * performance = the plan another performance of the event in that venue has.
   */
  seatingPlanId?: string | null;
  label?: LocalizedText;
  /** Cancel or restore; a draft event's performance is simply deleted instead. */
  status?: "scheduled" | "cancelled";
};

export type EventRow = typeof event.$inferSelect;
export type PerformanceRow = typeof performance.$inferSelect;

export const toPerformance = (r: PerformanceRow): Performance => ({
  id: r.id,
  slug: r.slug,
  startsAt: r.startsAt,
  endsAt: r.endsAt,
  doorsOpenAt: r.doorsOpenAt,
  venueId: r.venueId,
  capacity: r.capacity,
  seatingPlanId: r.seatingPlanId,
  seatingPlanVersionId: r.seatingPlanVersionId,
  label: r.label,
  status: r.status,
});

/** Database rules → our error codes. Only the slug's own constraints: any other duplicate is a bug, not the user's slug. */
export const write = <T>(fn: () => Promise<T>) =>
  withPgErrors(fn, {
    foreignKey: {
      event_season_id_season_id_fk: "season_invalid",
      performance_venue_id_venue_id_fk: "venue_invalid",
      performance_seating_plan_id_seating_plan_id_fk: "seating_plan_invalid",
    },
    unique: { performance_event_slug_unique: "performance_exists", event_slug_unique: "slug_taken", event_slug_pkey: "slug_taken" },
    check: { performance_ends_after_start: "performance_times", performance_doors_before_start: "performance_times" },
  });

export async function orgSettings(q: Reader): Promise<{ timezone: string; defaultLocale: Locale }> {
  const { timezone, defaultLocale } = await getRegional(q);
  return { timezone, defaultLocale };
}

export async function takenSlugs(tx: Tx, exceptEventId?: string): Promise<Set<string>> {
  const current = await tx
    .select({ slug: event.slug })
    .from(event)
    .where(exceptEventId ? ne(event.id, exceptEventId) : undefined);
  const earlier = await tx
    .select({ slug: eventSlug.slug })
    .from(eventSlug)
    .where(exceptEventId ? ne(eventSlug.eventId, exceptEventId) : undefined);
  return new Set([...current, ...earlier].map((r) => r.slug));
}

export const eventLabel = (row: Pick<EventRow, "slug">) => row.slug;

/** An event with everything on its page. `q`: the caller's transaction, if any. */
export async function detail(row: EventRow, q: Reader = db()): Promise<EventDetail> {
  const fileIds = [...row.descriptionFileIds, ...(row.imageFileId ? [row.imageFileId] : [])];
  // One after the other: `q` may be a transaction, and one connection takes one query at a time.
  const performances = await q.select().from(performance).where(eq(performance.eventId, row.id)).orderBy(asc(performance.startsAt));
  const images = fileIds.length ? await q.select().from(file).where(inArray(file.id, fileIds)) : [];
  const ticketTypes = await listTicketTypes(row.id, q);
  const view = new Map(images.map((f) => [f.id, toFileView(f)]));
  const zones = await zonesOf(performances, q);
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    subtitle: row.subtitle,
    description: row.description,
    descriptionImages: Object.fromEntries(row.descriptionFileIds.flatMap((id) => (view.has(id) ? [[id, view.get(id)!]] : []))),
    image: row.imageFileId ? (view.get(row.imageFileId) ?? null) : null,
    status: row.status,
    publishedAt: row.publishedAt,
    visibility: row.visibility,
    preventSingleSeats: row.settings.preventSingleSeats !== false,
    seasonId: row.seasonId,
    duplicatedFromEventId: row.duplicatedFromEventId,
    performances: performances.map(toPerformance),
    ticketTypes,
    zones,
    hasNameCard: row.nameCard !== null,
  };
}

export async function getEvent(id: string): Promise<EventDetail | null> {
  const [row] = await db().select().from(event).where(eq(event.id, id));
  return row ? detail(row) : null;
}

// ---------- Reading ----------

/** Newest first (by first performance, then creation). `seasonId: null` = without season. */
export async function listEvents(filter: { seasonId?: string | null } = {}): Promise<EventSummary[]> {
  const rows = await db()
    .select({
      id: event.id,
      slug: event.slug,
      title: event.title,
      status: event.status,
      seasonId: event.seasonId,
      performanceCount: count(performance.id),
      firstStartsAt: min(performance.startsAt),
      lastStartsAt: max(performance.startsAt),
    })
    .from(event)
    .leftJoin(performance, eq(performance.eventId, event.id))
    .where(
      filter.seasonId === undefined ? undefined : filter.seasonId === null ? isNull(event.seasonId) : eq(event.seasonId, filter.seasonId),
    )
    .groupBy(event.id)
    .orderBy(sql`min(${performance.startsAt}) desc nulls first`, desc(event.createdAt));
  return rows.map((r) => ({ ...r, firstStartsAt: r.firstStartsAt ?? null, lastStartsAt: r.lastStartsAt ?? null }));
}

/** By current slug; an earlier slug gives `{ redirect: currentSlug }`. */
export async function findEventBySlug(slug: string): Promise<EventDetail | { redirect: string } | null> {
  const [row] = await db().select().from(event).where(eq(event.slug, slug));
  if (row) return detail(row);
  const [old] = await db()
    .select({ slug: event.slug })
    .from(eventSlug)
    .innerJoin(event, eq(event.id, eventSlug.eventId))
    .where(eq(eventSlug.slug, slug));
  return old ? { redirect: old.slug } : null;
}

// ---------- Events ----------

export async function createEvent(input: { title: LocalizedText; seasonId?: string | null }, actor: Actor): Promise<EventDetail> {
  const row = await write(() =>
    db().transaction(async (tx) => {
      await advisoryLock(tx, ADVISORY_LOCKS.eventSlug);
      const { defaultLocale } = await orgSettings(tx);
      const slug = uniqueSlug(slugify(resolveText(input.title, defaultLocale, defaultLocale)), await takenSlugs(tx), "event");
      const created = one(
        await tx
          .insert(event)
          .values({ title: input.title, seasonId: input.seasonId ?? null, slug })
          .returning(),
      );
      await recordChange(tx, actor, {
        action: "event.create",
        entity: { type: "event", id: created.id, label: eventLabel(created) },
        after: { title: created.title, seasonId: created.seasonId },
      });
      return created;
    }),
  );
  return detail(row);
}

const auditableEvent = (r: Pick<EventRow, "title" | "subtitle" | "slug" | "seasonId" | "visibility" | "imageFileId" | "settings">) => ({
  preventSingleSeats: r.settings.preventSingleSeats !== false,
  imageFileId: r.imageFileId,
  title: r.title,
  subtitle: r.subtitle,
  slug: r.slug,
  seasonId: r.seasonId,
  visibility: r.visibility,
});

/**
 * The description after applying `patch` (per language): cleaned, empty languages dropped,
 * with the files it uses. Every image must be an upload for events (purpose "image").
 */
async function nextDescription(tx: Tx, current: Description, patch: Partial<Record<Locale, unknown>>) {
  const next: Description = { ...current };
  for (const locale of LOCALES) {
    if (!(locale in patch)) continue;
    const value = patch[locale];
    const doc = value === null ? null : sanitizeRichText(value);
    if (value !== null && !doc) throw new DomainError("description_invalid");
    if (!doc || isEmptyRichText(doc)) delete next[locale];
    else next[locale] = doc;
  }
  const fileIds = [...new Set(Object.values(next).flatMap((doc) => richTextFileIds(doc)))];
  if (fileIds.length) {
    const found = await tx
      .select({ id: file.id })
      .from(file)
      .where(and(inArray(file.id, fileIds), eq(file.purpose, "image")));
    if (found.length !== fileIds.length) throw new DomainError("description_invalid");
  }
  return { description: next, descriptionFileIds: fileIds };
}

/** Changes the given fields. A new slug keeps the old one for redirects. */
export async function updateEvent(id: string, input: EventPatch, actor: Actor): Promise<EventDetail> {
  const row = await write(() =>
    db().transaction(async (tx) => {
      const current = await lockEvent(tx, id);
      const { description: descriptionPatch, preventSingleSeats, ...patch } = input;
      const described = descriptionPatch ? await nextDescription(tx, current.description, descriptionPatch) : {};
      if (patch.imageFileId) {
        const [image] = await tx
          .select({ id: file.id })
          .from(file)
          .where(and(eq(file.id, patch.imageFileId), eq(file.purpose, "image")));
        if (!image) throw new DomainError("image_invalid");
      }
      if (patch.slug !== undefined && patch.slug !== current.slug) {
        await advisoryLock(tx, ADVISORY_LOCKS.eventSlug);
        if ((await takenSlugs(tx, id)).has(patch.slug)) throw new DomainError("slug_taken");
        await tx.delete(eventSlug).where(and(eq(eventSlug.eventId, id), eq(eventSlug.slug, patch.slug)));
        await tx.insert(eventSlug).values({ slug: current.slug, eventId: id }).onConflictDoNothing();
      }
      const updated = one(
        await tx
          .update(event)
          .set({
            // Always something to set: a change without fields is no error.
            updatedAt: new Date(),
            ...patch,
            ...described,
            ...(preventSingleSeats === undefined ? {} : { settings: { ...current.settings, preventSingleSeats } }),
          })
          .where(eq(event.id, id))
          .returning(),
      );
      // The full text would bloat the audit trail: only which languages changed.
      const changedLanguages = LOCALES.filter(
        (l) => JSON.stringify(current.description[l] ?? null) !== JSON.stringify(updated.description[l] ?? null),
      );
      await recordChange(tx, actor, {
        action: "event.update",
        entity: { type: "event", id, label: eventLabel(updated) },
        before: auditableEvent(current),
        after: auditableEvent(updated),
        extra: changedLanguages.length ? { description: { to: changedLanguages } } : undefined,
      });
      return updated;
    }),
  );
  return detail(row);
}

/** Throws when anything was ordered (or sits in a basket) for one of the event's performances. */
async function refuseWithOrders(tx: Tx, eventId: string): Promise<void> {
  const rows = await tx.select({ id: performance.id }).from(performance).where(eq(performance.eventId, eventId));
  const ids = rows.map((r) => r.id);
  if (await performancesHaveOrders(tx, ids)) throw new DomainError("event_has_orders");
}

/** Only a draft can be deleted (with its performances). */
export async function deleteEvent(id: string, actor: Actor): Promise<void> {
  await db().transaction(async (tx) => {
    const current = await lockEvent(tx, id);
    if (current.status !== "draft") throw new DomainError("event_not_draft");
    await refuseWithOrders(tx, id);
    await tx.delete(event).where(eq(event.id, id));
    await recordChange(tx, actor, {
      action: "event.delete",
      entity: { type: "event", id, label: eventLabel(current) },
      before: { title: current.title },
    });
  });
}

/**
 * A new draft with the same texts, image, visibility, settings, name card and ticket types, e.g. last
 * year's show. Without performances and season: those differ every time.
 */
export async function duplicateEvent(id: string, actor: Actor): Promise<EventDetail> {
  const row = await db().transaction(async (tx) => {
    const source = await lockEvent(tx, id);
    await advisoryLock(tx, ADVISORY_LOCKS.eventSlug);
    const slug = uniqueSlug(source.slug, await takenSlugs(tx), "event");
    const copy = one(
      await tx
        .insert(event)
        .values({
          slug,
          title: source.title,
          subtitle: source.subtitle,
          description: source.description,
          descriptionFileIds: source.descriptionFileIds,
          imageFileId: source.imageFileId,
          visibility: source.visibility,
          maxTicketsPerOrder: source.maxTicketsPerOrder,
          settings: source.settings,
          nameCard: source.nameCard,
          nameCardFileId: source.nameCardFileId,
          duplicatedFromEventId: source.id,
        })
        .returning(),
    );
    await copyTicketTypes(tx, source.id, copy.id);
    await recordAudit(tx, actor, {
      action: "event.duplicate",
      entityType: "event",
      entityId: copy.id,
      entityLabel: eventLabel(copy),
      changes: { duplicatedFrom: { to: source.slug } },
    });
    return copy;
  });
  return detail(row);
}

// ---------- Publishing ----------

// Status changes (src/core/events/publish.ts).

function publishInput(
  e: EventDetail,
  ready: ReadonlyMap<string, boolean>,
  outdated: ReadonlySet<string>,
  hasPaymentMethod: boolean,
): Parameters<typeof checkPublish>[0] {
  return {
    performances: e.performances.map((p) => ({
      ...p,
      seatingPlanReady: !p.seatingPlanId || !!p.seatingPlanVersionId || ready.get(p.seatingPlanId) === true,
      seatingPlanOutdated: !!p.seatingPlanVersionId && outdated.has(p.seatingPlanVersionId),
    })),
    ticketTypes: e.ticketTypes,
    zones: e.zones,
    hasDescription: Object.values(e.description).some((doc) => !isEmptyRichText(doc)),
    hasImage: !!e.image,
    hasSeason: !!e.seasonId,
    hasPaymentMethod,
  };
}

/** The checklist for this event, read with `q` (the transaction when publishing). */
async function publishCheckOf(e: EventDetail, q: Reader, now: Date): Promise<PublishCheck> {
  const planIds = e.performances.flatMap((p) => (p.seatingPlanId && !p.seatingPlanVersionId ? [p.seatingPlanId] : []));
  const versionIds = e.performances.flatMap((p) => (p.seatingPlanVersionId ? [p.seatingPlanVersionId] : []));
  const ready = await plansReady(q, planIds);
  const outdated = await outdatedVersions(q, versionIds);
  const provider = await defaultProvider(q);
  return checkPublish(publishInput(e, ready, outdated, provider !== null), now);
}

/** What stands in the way of publishing (problems) and what is worth a look (warnings). */
export async function getPublishCheck(id: string, now = new Date()): Promise<PublishCheck> {
  const found = await getEvent(id);
  if (!found) throw new DomainError("event_not_found");
  return publishCheckOf(found, db(), now);
}

/**
 * Moves an event to another status (src/core/events/publish.ts). Publishing runs the checklist
 * again, inside the transaction, so nothing changed in between.
 */
export async function changeEventStatus(id: string, to: EventStatus, actor: Actor, now = new Date()): Promise<EventDetail> {
  const row = await db().transaction(async (tx) => {
    const current = await lockEvent(tx, id);
    if (!canTransition(current.status, to)) throw new DomainError("status_transition_invalid");
    // A draft is hidden from buyers and the scanner, and its dates can be removed: not once anyone ordered.
    if (to === "draft") await refuseWithOrders(tx, id);
    if (to === "published") {
      // Every change to performances and ticket types locks this event row first, so the
      // check still holds when we commit.
      const found = await detail(current, tx);
      const { problems } = await publishCheckOf(found, tx, now);
      if (problems.length)
        throw new DomainError(
          "publish_blocked",
          problems.map((p) => ({ path: p.code, message: p.performanceId ?? "" })),
        );
      // Freeze the seating plans: from now on, editing a plan does not change this event.
      const rows = await tx.select().from(performance).where(eq(performance.eventId, id));
      const notReady = await freezePerformances(tx, rows, actor);
      if (notReady.length)
        throw new DomainError(
          "publish_blocked",
          notReady.map((performanceId) => ({ path: "seating_plan_not_ready", message: performanceId })),
        );
    }
    const updated = one(
      await tx
        .update(event)
        .set({ status: to, ...(to === "published" && !current.publishedAt ? { publishedAt: now } : {}) })
        .where(eq(event.id, id))
        .returning(),
    );
    await recordAudit(tx, actor, {
      action: "event.status_change",
      entityType: "event",
      entityId: id,
      entityLabel: eventLabel(updated),
      changes: { status: { from: current.status, to } },
    });
    return updated;
  });
  return detail(row);
}
