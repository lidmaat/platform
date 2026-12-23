import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { auditLog } from "@/db/schema";
import { type Season, seasonForDay } from "@/modules/seasons";
import { resetDatabase, seedOrg, signInAs } from "@test/helpers";

const api = createApi();
const ORIGIN = "http://localhost:3000";

function call(method: string, path: string, cookie?: string, body?: object) {
  return api.request(`${ORIGIN}/api/v1${path}`, {
    method,
    headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}

const s2027 = { name: { nl: "Seizoen 2027–2028", en: "Season 2027–2028" }, startsOn: "2027-09-01", endsOn: "2028-08-31" };

let admin: string;
beforeEach(async () => {
  await resetDatabase();
  await seedOrg({ defaultLocale: "nl" });
  admin = await signInAs("admin");
});

const create = async (body: object) => (await (await call("POST", "/seasons", admin, body)).json()) as Season;

describe("/seasons", () => {
  it("needs events.manage", async () => {
    expect((await call("GET", "/seasons")).status).toBe(401);
    expect((await call("GET", "/seasons", await signInAs("board"))).status).toBe(403);
  });

  it("adds a season with a slug from the name in the default language", async () => {
    const res = await call("POST", "/seasons", admin, s2027);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ ...s2027, slug: "seizoen-2027-2028" });
  });

  it("needs a name and a valid period", async () => {
    for (const body of [
      { ...s2027, name: {} },
      { ...s2027, name: { nl: "  " } },
      { ...s2027, startsOn: "2027-13-01" },
      { ...s2027, endsOn: "2027-08-31" },
    ]) {
      expect((await call("POST", "/seasons", admin, body)).status).toBe(400);
    }
  });

  it("refuses overlapping seasons; touching ones are fine", async () => {
    await create(s2027);
    const overlap = await call("POST", "/seasons", admin, { name: { nl: "X" }, startsOn: "2028-08-31", endsOn: "2029-08-31" });
    expect(overlap.status).toBe(409);
    expect(await overlap.json()).toMatchObject({ code: "season_overlap" });
    expect((await call("POST", "/seasons", admin, { name: { nl: "Volgend" }, startsOn: "2028-09-01", endsOn: "2029-08-31" })).status).toBe(
      201,
    );
  });

  it("keeps the slug when renamed, and makes new ones unique", async () => {
    const first = await create(s2027);
    const renamed = await call("PATCH", `/seasons/${first.id}`, admin, { name: { nl: "Jubileumseizoen" } });
    expect(await renamed.json()).toMatchObject({ name: { nl: "Jubileumseizoen" }, slug: "seizoen-2027-2028" });
    const second = await create({ ...s2027, startsOn: "2030-09-01", endsOn: "2031-08-31" });
    expect(second.slug).toBe("seizoen-2027-2028-2");
  });

  it("gives two seasons created at the same time different slugs", async () => {
    const [a, b] = await Promise.all([
      call("POST", "/seasons", admin, s2027),
      call("POST", "/seasons", admin, { ...s2027, startsOn: "2030-09-01", endsOn: "2031-08-31" }),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const slugs = [(await a.json()) as Season, (await b.json()) as Season].map((s) => s.slug);
    expect(new Set(slugs).size).toBe(2);
  });

  it("takes a change without fields as no change", async () => {
    const season = await create(s2027);
    const res = await call("PATCH", `/seasons/${season.id}`, admin, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(season);
  });

  it("refuses a change that ends before it starts", async () => {
    const season = await create(s2027);
    const res = await call("PATCH", `/seasons/${season.id}`, admin, { endsOn: "2027-01-01" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "season_dates" });
  });

  it("lists newest first and finds the season of a day", async () => {
    await create(s2027);
    await create({ name: { nl: "Volgend" }, startsOn: "2028-09-01", endsOn: "2029-08-31" });
    const list = (await (await call("GET", "/seasons", admin)).json()) as { seasons: Season[] };
    expect(list.seasons.map((s) => s.startsOn)).toEqual(["2028-09-01", "2027-09-01"]);
    expect((await seasonForDay("2028-08-31"))?.slug).toBe("seizoen-2027-2028");
    expect((await seasonForDay("2028-09-01"))?.slug).toBe("volgend");
    expect(await seasonForDay("2026-01-01")).toBeNull();
  });

  it("deletes, and records everything in the audit trail", async () => {
    const season = await create(s2027);
    await call("PATCH", `/seasons/${season.id}`, admin, { endsOn: "2028-06-30" });
    expect((await call("DELETE", `/seasons/${season.id}`, admin)).status).toBe(204);
    expect((await call("DELETE", `/seasons/${season.id}`, admin)).status).toBe(404);

    const rows = await db().select().from(auditLog).orderBy(auditLog.createdAt, auditLog.id);
    expect(rows.map((r) => [r.action, r.entityLabel, r.changes])).toEqual([
      ["season.create", "seizoen-2027-2028", { name: { to: s2027.name }, startsOn: { to: "2027-09-01" }, endsOn: { to: "2028-08-31" } }],
      ["season.update", "seizoen-2027-2028", { endsOn: { from: "2028-08-31", to: "2028-06-30" } }],
      [
        "season.delete",
        "seizoen-2027-2028",
        { name: { from: s2027.name }, startsOn: { from: "2027-09-01" }, endsOn: { from: "2028-06-30" } },
      ],
    ]);
  });
});
