import { beforeEach, describe, expect, it } from "vitest";
import { resetDatabase } from "@test/helpers";
import { CHECK_VIOLATION, db, pgError } from "@/db";
import { emailLog, organization } from "./schema";
import { sql } from "drizzle-orm";
import { runMigrations } from "./migrate";
import { auth } from "@/modules/auth";
import { event, performance, season, ticketType, venue } from "@/db/schema";
import { findEventBySlug } from "@/modules/events";
import { DEMO_EVENT_SLUG, DEMO_THEATRE_SLUG, seedDemo } from "./seed-demo";

describe("constraints", () => {
  // What the API checks with zod, the database keeps too.

  async function refused(run: () => Promise<unknown>): Promise<string | undefined> {
    try {
      await run();
    } catch (err) {
      expect(pgError(err)?.code).toBe(CHECK_VIOLATION);
      return pgError(err)?.constraint;
    }
    return undefined;
  }

  describe("check constraints", () => {
    beforeEach(resetDatabase);

    it("refuse an organization with a language, form or color the code does not know", async () => {
      const insert = (values: Partial<typeof organization.$inferInsert>) => () =>
        db()
          .insert(organization)
          .values({ name: "Test", ...values });
      expect(await refused(insert({ defaultLocale: "fr" as never, enabledLocales: ["nl"] }))).toBe("organization_default_locale");
      expect(await refused(insert({ defaultLocale: "nl", enabledLocales: ["en"] }))).toBe("organization_enabled_locales");
      expect(await refused(insert({ enabledLocales: ["nl", "fr" as never] }))).toBe("organization_enabled_locales");
      expect(await refused(insert({ legalForm: "bv" as never }))).toBe("organization_legal_form");
      expect(await refused(insert({ brandColor: "red" }))).toBe("organization_brand_color");
      await db().insert(organization).values({ name: "Fine", legalForm: "vzw", brandColor: "#0e7490" });
      expect(await db().select().from(organization)).toHaveLength(1);
    });

    it("refuse a mail in a language the code does not know", async () => {
      expect(
        await refused(() =>
          db()
            .insert(emailLog)
            .values({ toEmail: "a@b.c", template: "test", locale: "de" as never }),
        ),
      ).toBe("email_log_locale");
    });
  });
});

describe("migrations", () => {
  // The web process and a standalone worker both migrate at startup (src/server/startup.ts,
  // src/server/worker.ts); the advisory lock lets them do that at the same time.

  describe("runMigrations", () => {
    it("can run in several processes at once", async () => {
      const before = await db().execute<{ count: number }>(sql`select count(*)::int as count from drizzle.__drizzle_migrations`);
      await Promise.all([runMigrations(), runMigrations(), runMigrations()]);
      const after = await db().execute<{ count: number }>(sql`select count(*)::int as count from drizzle.__drizzle_migrations`);
      expect(after.rows[0]!.count).toBe(before.rows[0]!.count);
    });
  });
});

describe("demo seed", () => {
  beforeEach(resetDatabase);

  describe("seedDemo", () => {
    it("fills an empty database: organization, admin, a published and a draft event", async () => {
      const report = await seedDemo(new Date("2027-01-10T12:00:00Z"));
      expect(report.admin?.email).toBe("admin@lidmaat.test");

      // The admin can sign in with the password shown once.
      const res = await auth().api.signInEmail({
        body: { email: report.admin!.email, password: report.admin!.password },
        asResponse: true,
      });
      expect(res.ok).toBe(true);

      const demo = await findEventBySlug(DEMO_EVENT_SLUG);
      expect(demo && "id" in demo && demo).toMatchObject({
        status: "published",
        subtitle: { nl: "Een familievoorstelling" },
        image: { width: 1600, height: 900 },
      });
      if (!demo || !("id" in demo)) throw new Error("no demo event");
      expect(demo.performances.map((p) => [p.slug, p.capacity])).toEqual([
        ["2027-02-14-2000", 120],
        ["2027-02-15-2000", 120],
        ["2027-02-16-1500", 120],
      ]);
      expect(demo.ticketTypes.map((t) => [t.name.nl, t.priceCents])).toEqual([
        ["Volwassene", 1250],
        ["Kind -12", 800],
        ["Vrijkaart", null],
      ]);
      expect(Object.keys(demo.description).sort()).toEqual(["en", "nl"]);
      const [s] = await db().select().from(season);
      expect([s!.startsOn, s!.endsOn]).toEqual(["2026-09-01", "2027-08-31"]);
      expect((await db().select().from(event)).map((e) => e.status).sort()).toEqual(["draft", "published", "published"]);

      // The theatre: a frozen plan of rows with two zones, priced differently.
      const theatre = await findEventBySlug(DEMO_THEATRE_SLUG);
      if (!theatre || !("id" in theatre)) throw new Error("no theatre event");
      expect(theatre.status).toBe("published");
      expect(theatre.performances.map((p) => p.seatingPlanVersionId !== null)).toEqual([true, true]);
      expect(theatre.zones.map((z) => z.key).sort()).toEqual(["balcony", "stalls"]);
      expect(theatre.ticketTypes[0]).toMatchObject({ priceCents: 1500, zonePrices: { balcony: 1000 } });
    });

    it("can run again without adding anything twice", async () => {
      await seedDemo();
      const second = await seedDemo();
      expect(second.admin).toBeUndefined();
      expect(second.created).toEqual([]);
      expect(await db().select().from(venue)).toHaveLength(2);
      expect(await db().select().from(event)).toHaveLength(3);
      expect(await db().select().from(performance)).toHaveLength(6);
      expect(await db().select().from(ticketType)).toHaveLength(5);
    });
  });
});
