import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { auditLog, event, file, seatingPlan } from "@/db/schema";
import { findEventBySlug } from "@/modules/events";
import { resetDatabase, seedOrg, signInAs } from "@test/helpers";
import sharp from "sharp";
import { cleanupUnusedFiles } from "@/modules/files";

describe("events", () => {
  const api = createApi();
  const ORIGIN = "http://localhost:3000";

  function call(method: string, path: string, cookie?: string, body?: object) {
    return api.request(`${ORIGIN}/api/v1${path}`, {
      method,
      headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  type Perf = { id: string; slug: string; startsAt: string; capacity: number | null; venueId: string | null };
  type Ev = { id: string; slug: string; status: string; seasonId: string | null; performances: Perf[] };

  let admin: string;
  beforeEach(async () => {
    await resetDatabase();
    await seedOrg({ defaultLocale: "nl", timezone: "Europe/Brussels" });
    admin = await signInAs("admin");
  });

  const json = async <T>(res: Response) => (await res.json()) as T;
  const createEvent = async (title = "Peter Pan", extra: object = {}) =>
    json<Ev>(await call("POST", "/events", admin, { title: { nl: title }, ...extra }));
  const addPerformance = (eventId: string, body: object) => call("POST", `/events/${eventId}/performances`, admin, body);

  describe("events", () => {
    it("need events.manage", async () => {
      expect((await call("GET", "/events")).status).toBe(401);
      expect((await call("POST", "/events", await signInAs("board"), { title: { nl: "X" } })).status).toBe(403);
    });

    it("start as a draft with a slug from the Dutch title, unique", async () => {
      const first = await createEvent("Peter Pan!");
      expect(first).toMatchObject({ slug: "peter-pan", status: "draft", performances: [] });
      expect((await createEvent("Peter Pan")).slug).toBe("peter-pan-2");
    });

    it("keep earlier slugs, which redirect and stay reserved", async () => {
      const ev = await createEvent("Peter Pan");
      const res = await call("PATCH", `/events/${ev.id}`, admin, { slug: "peter-pan-2027" });
      expect(await res.json()).toMatchObject({ slug: "peter-pan-2027" });

      expect(await findEventBySlug("peter-pan")).toEqual({ redirect: "peter-pan-2027" });
      expect(await findEventBySlug("peter-pan-2027")).toMatchObject({ id: ev.id });
      // Nobody else gets the old slug, not even a new event with the same title.
      expect((await createEvent("Peter Pan")).slug).toBe("peter-pan-2");
      const other = await createEvent("Assepoester");
      const taken = await call("PATCH", `/events/${other.id}`, admin, { slug: "peter-pan" });
      expect(taken.status).toBe(409);
      expect(await taken.json()).toMatchObject({ code: "slug_taken" });
      // Going back to an earlier slug of its own is fine.
      expect(await (await call("PATCH", `/events/${ev.id}`, admin, { slug: "peter-pan" })).json()).toMatchObject({ slug: "peter-pan" });
      expect(await findEventBySlug("peter-pan-2027")).toEqual({ redirect: "peter-pan" });
    });

    it("tell whether a slug is free for an event", async () => {
      const ev = await createEvent("Peter Pan");
      await call("PATCH", `/events/${ev.id}`, admin, { slug: "peter-pan-2027" });
      const other = await createEvent("Assepoester");
      const check = (id: string, slug: string, cookie = admin) => call("GET", `/events/${id}/slug-check?slug=${slug}`, cookie);

      expect(await (await check(other.id, "sneeuwwitje")).json()).toEqual({ available: true });
      expect(await (await check(other.id, "peter-pan-2027")).json()).toEqual({ available: false });
      // An earlier slug stays reserved, but not for the event that had it.
      expect(await (await check(other.id, "peter-pan")).json()).toEqual({ available: false });
      expect(await (await check(ev.id, "peter-pan")).json()).toEqual({ available: true });
      expect(await (await check(ev.id, "peter-pan-2027")).json()).toEqual({ available: true });
      expect((await check(ev.id, "peter_pan")).status).toBe(400);
      expect((await check(ev.id, "vrij", await signInAs("board"))).status).toBe(403);
      expect(await json(await check(crypto.randomUUID(), "vrij"))).toMatchObject({ code: "event_not_found", status: 404 });
    });

    it("refuse an invalid slug", async () => {
      const ev = await createEvent();
      for (const slug of ["Peter Pan", "peter_pan", "-peter", ""]) {
        expect((await call("PATCH", `/events/${ev.id}`, admin, { slug })).status).toBe(400);
      }
    });

    it("belong to an existing season, or none", async () => {
      const res = await call("POST", "/events", admin, { title: { nl: "X" }, seasonId: "0195f0c4-0000-7000-8000-000000000000" });
      expect(await res.json()).toMatchObject({ code: "season_invalid" });
    });

    it("takes a change without fields as no change", async () => {
      const ev = await createEvent();
      const res = await call("PATCH", `/events/${ev.id}`, admin, {});
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id: ev.id, slug: ev.slug });
    });

    it("can be duplicated without performances and season", async () => {
      const season = await json<{ id: string }>(
        await call("POST", "/seasons", admin, { name: { nl: "S" }, startsOn: "2027-01-01", endsOn: "2027-12-31" }),
      );
      const ev = await createEvent("Peter Pan", { seasonId: season.id });
      await call("PATCH", `/events/${ev.id}`, admin, { subtitle: { nl: "De musical" }, visibility: "unlisted" });
      await addPerformance(ev.id, { startsAt: "2027-03-14T20:00:00+01:00" });

      const copy = await json<Ev & { subtitle: object; visibility: string; duplicatedFromEventId: string }>(
        await call("POST", `/events/${ev.id}/duplicate`, admin),
      );
      expect(copy).toMatchObject({
        slug: "peter-pan-2",
        status: "draft",
        seasonId: null,
        subtitle: { nl: "De musical" },
        visibility: "unlisted",
        duplicatedFromEventId: ev.id,
        performances: [],
      });
    });

    it("can only be deleted as a draft", async () => {
      const ev = await createEvent();
      await addPerformance(ev.id, { startsAt: "2027-03-14T20:00:00+01:00" });
      await db().update(event).set({ status: "published" }).where(eq(event.id, ev.id));
      expect(await json(await call("DELETE", `/events/${ev.id}`, admin))).toMatchObject({ code: "event_not_draft" });
      await db().update(event).set({ status: "draft" }).where(eq(event.id, ev.id));
      expect((await call("DELETE", `/events/${ev.id}`, admin)).status).toBe(204);
      expect((await call("GET", `/events/${ev.id}`, admin)).status).toBe(404);
    });

    it("are listed newest first, by season", async () => {
      const season = await json<{ id: string }>(
        await call("POST", "/seasons", admin, { name: { nl: "S" }, startsOn: "2027-01-01", endsOn: "2027-12-31" }),
      );
      const old = await createEvent("Oud", { seasonId: season.id });
      await addPerformance(old.id, { startsAt: "2027-01-10T20:00:00+01:00" });
      await addPerformance(old.id, { startsAt: "2027-01-11T20:00:00+01:00" });
      const recent = await createEvent("Nieuw");
      await addPerformance(recent.id, { startsAt: "2027-06-10T20:00:00+02:00" });

      const all = await json<{ events: { slug: string; performanceCount: number; firstStartsAt: string }[] }>(
        await call("GET", "/events", admin),
      );
      expect(all.events.map((e) => [e.slug, e.performanceCount])).toEqual([
        ["nieuw", 1],
        ["oud", 2],
      ]);
      expect(all.events[0]).toMatchObject({ status: "draft", visibility: "public" });
      expect(all.events[1]!.firstStartsAt).toBe("2027-01-10T19:00:00.000Z");
      const inSeason = await json<{ events: { slug: string }[] }>(await call("GET", `/events?season=${season.id}`, admin));
      expect(inSeason.events.map((e) => e.slug)).toEqual(["oud"]);
      const without = await json<{ events: { slug: string }[] }>(await call("GET", "/events?season=none", admin));
      expect(without.events.map((e) => e.slug)).toEqual(["nieuw"]);
    });
  });

  describe("performances", () => {
    it("get a slug from their start in Brussels, and the venue's capacity", async () => {
      const venue = await json<{ id: string }>(await call("POST", "/venues", admin, { name: "Grote zaal", defaultCapacity: 120 }));
      const ev = await createEvent();
      const res = await addPerformance(ev.id, { startsAt: "2027-03-14T19:00:00Z", venueId: venue.id, label: { nl: "Première" } });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ slug: "2027-03-14-2000", capacity: 120, venueId: venue.id, label: { nl: "Première" } });
      // An explicit capacity wins, also "none".
      const other = await json<Perf>(await addPerformance(ev.id, { startsAt: "2027-03-15T19:00:00Z", venueId: venue.id, capacity: null }));
      expect(other.capacity).toBeNull();
    });

    it("refuse two at the same time, bad times and archived venues", async () => {
      const ev = await createEvent();
      await addPerformance(ev.id, { startsAt: "2027-03-14T20:00:00+01:00" });
      expect(await json(await addPerformance(ev.id, { startsAt: "2027-03-14T19:00:00Z" }))).toMatchObject({ code: "performance_exists" });
      expect(
        await json(await addPerformance(ev.id, { startsAt: "2027-03-15T20:00:00+01:00", endsAt: "2027-03-15T19:00:00+01:00" })),
      ).toMatchObject({ code: "performance_times" });
      expect(
        await json(await addPerformance(ev.id, { startsAt: "2027-03-15T20:00:00+01:00", doorsOpenAt: "2027-03-15T20:30:00+01:00" })),
      ).toMatchObject({ code: "performance_times" });
      expect((await addPerformance(ev.id, { startsAt: "14/03/2027 20:00" })).status).toBe(400);

      const venue = await json<{ id: string }>(await call("POST", "/venues", admin, { name: "Oud" }));
      await call("PATCH", `/venues/${venue.id}`, admin, { archived: true });
      expect(await json(await addPerformance(ev.id, { startsAt: "2027-03-16T20:00:00+01:00", venueId: venue.id }))).toMatchObject({
        code: "venue_invalid",
      });
    });

    it("refuse a year nobody means, like 27 typed for 2027", async () => {
      const ev = await createEvent();
      const ok = await json<Perf>(await addPerformance(ev.id, { startsAt: "2027-03-14T20:00:00+01:00" }));
      for (const body of [
        { startsAt: "0027-03-14T20:00:00+01:00" },
        { startsAt: "9999-12-31T23:59:59Z" },
        { doorsOpenAt: "0001-01-01T00:00:00Z" },
      ]) {
        const res = await call("PATCH", `/performances/${ok.id}`, admin, body);
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: "invalid_request" });
      }
    });

    it("say so when their seating plan is deleted at that moment", async () => {
      const ev = await createEvent();
      const venue = await json<{ id: string }>(await call("POST", "/venues", admin, { name: "Zaal" }));
      const plan = await json<{ id: string }>(await call("POST", `/venues/${venue.id}/seating-plans`, admin, { name: "Plan" }));
      let adding: ReturnType<typeof addPerformance> | undefined;
      await db().transaction(async (tx) => {
        await tx.delete(seatingPlan).where(eq(seatingPlan.id, plan.id));
        // Still sees the plan, then waits for this transaction.
        adding = addPerformance(ev.id, { startsAt: "2027-03-14T20:00:00+01:00", venueId: venue.id, seatingPlanId: plan.id });
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      const res = await adding!;
      expect(await res.json()).toMatchObject({ code: "seating_plan_invalid" });
    });

    it("follow a new start time in the URL only while the event is a draft", async () => {
      const ev = await createEvent();
      const perf = await json<Perf>(await addPerformance(ev.id, { startsAt: "2027-03-14T20:00:00+01:00", capacity: 80 }));
      const moved = await json<Perf>(await call("PATCH", `/performances/${perf.id}`, admin, { startsAt: "2027-03-14T19:30:00+01:00" }));
      expect(moved).toMatchObject({ slug: "2027-03-14-1930", capacity: 80 });

      await db().update(event).set({ status: "published" }).where(eq(event.id, ev.id));
      const later = await json<Perf>(await call("PATCH", `/performances/${perf.id}`, admin, { startsAt: "2027-03-14T20:15:00+01:00" }));
      expect(later).toMatchObject({ slug: "2027-03-14-1930", startsAt: "2027-03-14T19:15:00.000Z" });
      expect(await json(await call("DELETE", `/performances/${perf.id}`, admin))).toMatchObject({ code: "event_not_draft" });
    });

    it("keep their capacity when the venue is removed", async () => {
      const venue = await json<{ id: string }>(await call("POST", "/venues", admin, { name: "Grote zaal", defaultCapacity: 120 }));
      const ev = await createEvent();
      const perf = await json<Perf>(await addPerformance(ev.id, { startsAt: "2027-03-14T20:00:00+01:00", venueId: venue.id }));
      expect(await json(await call("PATCH", `/performances/${perf.id}`, admin, { venueId: null }))).toMatchObject({
        venueId: null,
        capacity: 120,
      });
    });

    it("never become unlimited without being asked", async () => {
      const bare = await json<{ id: string }>(await call("POST", "/venues", admin, { name: "Zonder capaciteit" }));
      const ev = await createEvent();
      const perf = await json<Perf>(await addPerformance(ev.id, { startsAt: "2027-03-14T20:00:00+01:00", capacity: 80 }));
      const moved = await call("PATCH", `/performances/${perf.id}`, admin, { venueId: bare.id });
      expect([moved.status, (await json<{ code: string }>(moved)).code]).toEqual([400, "capacity_required"]);
      expect((await call("PATCH", `/performances/${perf.id}`, admin, { venueId: bare.id, capacity: null })).status).toBe(200);
    });

    it("go in the audit trail, with the event", async () => {
      const ev = await createEvent();
      const perf = await json<Perf>(await addPerformance(ev.id, { startsAt: "2027-03-14T20:00:00+01:00" }));
      await call("PATCH", `/performances/${perf.id}`, admin, { capacity: 50 });
      await call("DELETE", `/performances/${perf.id}`, admin);
      await call("PATCH", `/events/${ev.id}`, admin, { slug: "pp" });

      const rows = await db().select().from(auditLog).orderBy(auditLog.createdAt, auditLog.id);
      expect(rows.map((r) => [r.action, r.entityLabel])).toEqual([
        ["event.create", "peter-pan"],
        ["event.performance_create", "peter-pan/2027-03-14-2000"],
        ["event.performance_update", "peter-pan/2027-03-14-2000"],
        ["event.performance_delete", "peter-pan/2027-03-14-2000"],
        ["event.update", "pp"],
      ]);
      expect(rows[2]!.changes).toEqual({ capacity: { to: 50 } });
      expect(rows[4]!.changes).toEqual({ slug: { from: "peter-pan", to: "pp" } });
    });
  });
});

describe("description", () => {
  const api = createApi();
  const ORIGIN = "http://localhost:3000";

  function call(method: string, path: string, cookie: string, body?: object) {
    return api.request(`${ORIGIN}/api/v1${path}`, {
      method,
      headers: { origin: ORIGIN, cookie, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async function upload(cookie: string, purpose: string) {
    const data = await sharp({ create: { width: 800, height: 400, channels: 3, background: "#0e5a66" } })
      .png()
      .toBuffer();
    const form = new FormData();
    form.append("purpose", purpose);
    form.append("file", new File([new Uint8Array(data)], "foto.png"));
    const res = await api.request(`${ORIGIN}/api/v1/files`, { method: "POST", headers: { origin: ORIGIN, cookie }, body: form });
    return ((await res.json()) as { id: string }).id;
  }

  const doc = (...content: unknown[]) => ({ type: "doc", content });
  const p = (t: string) => ({ type: "paragraph", content: [{ type: "text", text: t }] });

  let admin: string;
  let eventId: string;
  beforeEach(async () => {
    await resetDatabase();
    await seedOrg();
    admin = await signInAs("admin");
    eventId = ((await (await call("POST", "/events", admin, { title: { nl: "Peter Pan" } })).json()) as { id: string }).id;
  });

  const patch = (body: object) => call("PATCH", `/events/${eventId}`, admin, body);

  describe("event description", () => {
    it("is saved per language, cleaned, with its images", async () => {
      const photo = await upload(admin, "image");
      const res = await patch({
        description: {
          nl: doc(
            p("Een musical"),
            { type: "image", attrs: { fileId: photo, alt: "Cast", src: "https://evil.example/x.png" } },
            { type: "script" },
          ),
          en: doc(p("A musical")),
        },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { description: Record<string, unknown>; descriptionImages: Record<string, { url: string }> };
      expect(body.description.nl).toEqual(doc(p("Een musical"), { type: "image", attrs: { fileId: photo, alt: "Cast" } }));
      expect(body.descriptionImages[photo]!.url).toMatch(/^\/media\/.+\.webp$/);
      const [row] = await db().select().from(event).where(eq(event.id, eventId));
      expect(row!.descriptionFileIds).toEqual([photo]);
    });

    it("changes only the languages sent; null or empty removes one", async () => {
      await patch({ description: { nl: doc(p("NL")), en: doc(p("EN")) } });
      const res = await patch({ description: { en: null } });
      expect(((await res.json()) as { description: object }).description).toEqual({ nl: doc(p("NL")) });
      const emptied = await patch({ description: { nl: doc({ type: "paragraph" }) } });
      expect(((await emptied.json()) as { description: object }).description).toEqual({});
    });

    it("refuses images that are not event uploads, and what is not a document", async () => {
      const logo = await upload(admin, "logo");
      for (const nl of [
        doc({ type: "image", attrs: { fileId: logo, alt: "" } }),
        doc({ type: "image", attrs: { fileId: "0195f0c4-0000-7000-8000-000000000000", alt: "" } }),
      ]) {
        expect(await (await patch({ description: { nl } })).json()).toMatchObject({ code: "description_invalid" });
      }
      expect((await patch({ description: { nl: "<p>hi</p>" } })).status).toBe(400);
    });

    it("keeps its images from the file cleanup, until they are removed", async () => {
      const photo = await upload(admin, "image");
      await patch({ description: { nl: doc({ type: "image", attrs: { fileId: photo, alt: "" } }) } });
      await db()
        .update(file)
        .set({ createdAt: sql`now() - interval '2 days'` });
      expect(await cleanupUnusedFiles()).toBe(0);

      await patch({ description: { nl: doc(p("Zonder foto")) } });
      expect(await cleanupUnusedFiles()).toBe(1);
    });

    it("goes in the audit trail as the languages that changed", async () => {
      await patch({ description: { nl: doc(p("NL")) } });
      await patch({ description: { nl: doc(p("NL")) } });
      const rows = await db().select().from(auditLog).where(eq(auditLog.action, "event.update"));
      expect(rows.map((r) => r.changes)).toEqual([{ description: { to: ["nl"] } }]);
    });

    it("is copied with the event, images included", async () => {
      const photo = await upload(admin, "image");
      await patch({ description: { nl: doc({ type: "image", attrs: { fileId: photo, alt: "" } }) } });
      const copy = (await (await call("POST", `/events/${eventId}/duplicate`, admin)).json()) as { id: string; descriptionImages: object };
      expect(Object.keys(copy.descriptionImages)).toEqual([photo]);
    });
  });
});

describe("image", () => {
  const api = createApi();
  const ORIGIN = "http://localhost:3000";

  function call(method: string, path: string, cookie: string, body?: object) {
    return api.request(`${ORIGIN}/api/v1${path}`, {
      method,
      headers: { origin: ORIGIN, cookie, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async function upload(cookie: string, purpose: string, crop?: Record<string, string>) {
    const data = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: "#0e5a66" } })
      .jpeg()
      .toBuffer();
    const form = new FormData();
    form.append("purpose", purpose);
    form.append("file", new File([new Uint8Array(data)], "foto.jpg"));
    for (const [k, v] of Object.entries(crop ?? {})) form.append(k, v);
    return api.request(`${ORIGIN}/api/v1/files`, { method: "POST", headers: { origin: ORIGIN, cookie }, body: form });
  }

  // 16:9 out of a 1600 × 1200 photo: full width, 900 px high, 150 px from the top.
  const crop169 = { cropX: "0", cropY: "0.125", cropWidth: "1", cropHeight: "0.75" };

  let admin: string;
  let eventId: string;
  beforeEach(async () => {
    await resetDatabase();
    await seedOrg();
    admin = await signInAs("admin");
    eventId = ((await (await call("POST", "/events", admin, { title: { nl: "Peter Pan" } })).json()) as { id: string }).id;
  });

  describe("event image", () => {
    it("is cropped on upload", async () => {
      const res = await upload(admin, "image", crop169);
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ width: 1600, height: 900 });
    });

    it("refuses an incomplete or impossible crop", async () => {
      for (const crop of [
        { cropX: "0", cropY: "0" },
        { ...crop169, cropX: "0.5" },
        { ...crop169, cropWidth: "2" },
        { ...crop169, cropY: "abc" },
      ]) {
        const res = await upload(admin, "image", crop);
        expect(res.status).toBe(400);
      }
      expect(await (await upload(admin, "image", { ...crop169, cropX: "0.5" })).json()).toMatchObject({ code: "invalid_crop" });
    });

    it("is attached, shown and removed; only event uploads", async () => {
      const photo = (await (await upload(admin, "image", crop169)).json()) as { id: string; url: string };
      const saved = await call("PATCH", `/events/${eventId}`, admin, { imageFileId: photo.id });
      expect(await saved.json()).toMatchObject({ image: { id: photo.id, url: photo.url } });

      const logo = (await (await upload(admin, "logo")).json()) as { id: string };
      expect(await (await call("PATCH", `/events/${eventId}`, admin, { imageFileId: logo.id })).json()).toMatchObject({
        code: "image_invalid",
      });

      expect(await (await call("PATCH", `/events/${eventId}`, admin, { imageFileId: null })).json()).toMatchObject({ image: null });
      const rows = await db().select().from(auditLog).where(eq(auditLog.action, "event.update"));
      expect(rows.map((r) => Object.keys(r.changes))).toEqual([["imageFileId"], ["imageFileId"]]);
    });

    it("is kept by the file cleanup while attached", async () => {
      const photo = (await (await upload(admin, "image", crop169)).json()) as { id: string };
      await call("PATCH", `/events/${eventId}`, admin, { imageFileId: photo.id });
      await db()
        .update(file)
        .set({ createdAt: sql`now() - interval '2 days'` });
      expect(await cleanupUnusedFiles()).toBe(0);
    });
  });
});
