import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { getRegional } from "@/modules/organization";
import { recordChange } from "@/modules/audit";
import type { Actor } from "@/core/audit";
import { type LocalizedText, resolveText, slugify, uniqueSlug } from "@/core/text";
import { ADVISORY_LOCKS, advisoryLock, db, lockRow, one, type Tx, withPgErrors } from "@/db";
import { season } from "@/db/schema";

// Seasons (design doc 03 §season, page /dashboard/settings/seasons): a period the organization chooses.
// The database keeps them from overlapping; this module turns that into a clear error.

export type Season = { id: string; name: LocalizedText; slug: string; startsOn: string; endsOn: string };

export type SeasonInput = { name: LocalizedText; startsOn: string; endsOn: string };

type Row = typeof season.$inferSelect;

const toSeason = (row: Row): Season => ({ id: row.id, name: row.name, slug: row.slug, startsOn: row.startsOn, endsOn: row.endsOn });

const auditable = (s: Pick<Row, "name" | "startsOn" | "endsOn">) => ({ name: s.name, startsOn: s.startsOn, endsOn: s.endsOn });

/** Database rules → our error codes. */
const write = <T>(fn: () => Promise<T>) =>
  withPgErrors(fn, { exclusion: "season_overlap", check: "season_dates", foreignKey: "season_in_use" });

/** Newest first. */
export async function listSeasons(): Promise<Season[]> {
  const rows = await db().select().from(season).orderBy(desc(season.startsOn));
  return rows.map(toSeason);
}

export async function getSeason(id: string): Promise<Season | null> {
  const [row] = await db().select().from(season).where(eq(season.id, id));
  return row ? toSeason(row) : null;
}

/** The season a day (YYYY-MM-DD) falls in, to suggest it for a new event. */
export async function seasonForDay(day: string): Promise<Season | null> {
  const [row] = await db()
    .select()
    .from(season)
    .where(and(lte(season.startsOn, day), gte(season.endsOn, day)))
    .orderBy(asc(season.startsOn))
    .limit(1);
  return row ? toSeason(row) : null;
}

async function newSlug(tx: Tx, name: LocalizedText): Promise<string> {
  const { defaultLocale: locale } = await getRegional(tx);
  const taken = new Set((await tx.select({ slug: season.slug }).from(season)).map((r) => r.slug));
  return uniqueSlug(slugify(resolveText(name, locale, locale)), taken, "season");
}

export async function createSeason(input: SeasonInput, actor: Actor): Promise<Season> {
  return write(() =>
    db().transaction(async (tx) => {
      await advisoryLock(tx, ADVISORY_LOCKS.seasonSlug);
      const row = one(
        await tx
          .insert(season)
          .values({ ...input, slug: await newSlug(tx, input.name) })
          .returning(),
      );
      await recordChange(tx, actor, {
        action: "season.create",
        entity: { type: "season", id: row.id, label: row.slug },
        after: auditable(row),
      });
      return toSeason(row);
    }),
  );
}

/** Changes name and/or dates; the slug stays, so shared links keep working. */
export async function updateSeason(id: string, patch: Partial<SeasonInput>, actor: Actor): Promise<Season> {
  return write(() =>
    db().transaction(async (tx) => {
      const current = await lockRow(tx, season, id, "season_not_found");
      // `updatedAt` so there is always something to set: a change without fields is no error.
      const row = one(
        await tx
          .update(season)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(season.id, id))
          .returning(),
      );
      await recordChange(tx, actor, {
        action: "season.update",
        entity: { type: "season", id: id, label: row.slug },
        before: auditable(current),
        after: auditable(row),
      });
      return toSeason(row);
    }),
  );
}

/** Deletes a season no event belongs to (their foreign key refuses it otherwise). */
export async function deleteSeason(id: string, actor: Actor): Promise<void> {
  await write(() =>
    db().transaction(async (tx) => {
      const current = await lockRow(tx, season, id, "season_not_found");
      await tx.delete(season).where(eq(season.id, id));
      await recordChange(tx, actor, {
        action: "season.delete",
        entity: { type: "season", id, label: current.slug },
        before: auditable(current),
      });
    }),
  );
}
