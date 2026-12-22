import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { auditLog } from "@/db/schema";
import type { Venue } from "@/modules/venues";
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

const gent = { street: "Kerkstraat 1", postalCode: "9000", city: "Gent", country: "be" };

let admin: string;
beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
});

const create = async (body: object) => (await (await call("POST", "/venues", admin, body)).json()) as Venue;

describe("/venues", () => {
  it("needs events.manage", async () => {
    expect((await call("GET", "/venues")).status).toBe(401);
    expect((await call("GET", "/venues", await signInAs("board"))).status).toBe(403);
    expect((await call("POST", "/venues", await signInAs("box_office"), { name: "X" })).status).toBe(403);
  });

  it("adds a venue, with only a name or with everything", async () => {
    const res = await call("POST", "/venues", admin, {
      name: "  Grote zaal ",
      address: gent,
      defaultCapacity: 120,
      notes: "Sleutel bij de conciërge",
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      name: "Grote zaal",
      address: { country: "BE" },
      defaultCapacity: 120,
      notes: "Sleutel bij de conciërge",
      archived: false,
    });
    expect(await create({ name: "Foyer", notes: "  " })).toMatchObject({ address: null, notes: null, defaultCapacity: null });
  });

  it("refuses invalid input", async () => {
    for (const body of [
      {},
      { name: "" },
      { name: "X", defaultCapacity: 0 },
      { name: "X", defaultCapacity: 1.5 },
      { name: "X", address: { ...gent, country: "BEL" } },
    ]) {
      expect((await call("POST", "/venues", admin, body)).status).toBe(400);
    }
  });

  it("lists active venues by name; archived ones only when asked", async () => {
    await create({ name: "Zolder" });
    const foyer = await create({ name: "foyer" });
    await create({ name: "Grote zaal" });
    await call("PATCH", `/venues/${foyer.id}`, admin, { archived: true });

    const active = (await (await call("GET", "/venues", admin)).json()) as { venues: Venue[] };
    expect(active.venues.map((v) => v.name)).toEqual(["Grote zaal", "Zolder"]);
    const all = (await (await call("GET", "/venues?archived=true", admin)).json()) as { venues: Venue[] };
    expect(all.venues.map((v) => [v.name, v.archived])).toEqual([
      ["Grote zaal", false],
      ["Zolder", false],
      ["foyer", true],
    ]);
  });

  it("keeps names unique among active venues, whatever the case", async () => {
    const first = await create({ name: "Grote zaal" });
    const dup = await call("POST", "/venues", admin, { name: "grote ZAAL" });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toMatchObject({ code: "venue_name_taken" });

    // An archived venue frees its name; restoring it then clashes.
    await call("PATCH", `/venues/${first.id}`, admin, { archived: true });
    expect((await call("POST", "/venues", admin, { name: "Grote zaal" })).status).toBe(201);
    expect(await (await call("PATCH", `/venues/${first.id}`, admin, { archived: false })).json()).toMatchObject({
      code: "venue_name_taken",
    });
  });

  it("changes only the given fields; null clears", async () => {
    const venue = await create({ name: "Grote zaal", address: gent, defaultCapacity: 120 });
    const res = await call("PATCH", `/venues/${venue.id}`, admin, { defaultCapacity: null, notes: "Lift achteraan" });
    expect(await res.json()).toMatchObject({
      name: "Grote zaal",
      address: { city: "Gent" },
      defaultCapacity: null,
      notes: "Lift achteraan",
    });
    expect((await call("PATCH", "/venues/0195f0c4-0000-7000-8000-000000000000", admin, { name: "X" })).status).toBe(404);
  });

  it("deletes a venue nothing uses", async () => {
    const venue = await create({ name: "Grote zaal" });
    expect((await call("DELETE", `/venues/${venue.id}`, admin)).status).toBe(204);
    expect((await call("GET", `/venues/${venue.id}`, admin)).status).toBe(404);
    expect((await call("DELETE", `/venues/${venue.id}`, admin)).status).toBe(404);
  });

  it("goes in the audit trail", async () => {
    const venue = await create({ name: "Grote zaal", defaultCapacity: 120 });
    await call("PATCH", `/venues/${venue.id}`, admin, { name: "Grote zaal", defaultCapacity: 150 });
    await call("PATCH", `/venues/${venue.id}`, admin, { archived: true });
    await call("PATCH", `/venues/${venue.id}`, admin, { archived: false });
    await call("DELETE", `/venues/${venue.id}`, admin);

    const rows = await db().select().from(auditLog).orderBy(auditLog.createdAt, auditLog.id);
    expect(rows.map((r) => [r.action, r.entityLabel, r.changes])).toEqual([
      ["venue.create", "Grote zaal", { name: { to: "Grote zaal" }, defaultCapacity: { to: 120 } }],
      ["venue.update", "Grote zaal", { defaultCapacity: { from: 120, to: 150 } }],
      ["venue.archive", "Grote zaal", {}],
      ["venue.restore", "Grote zaal", {}],
      ["venue.delete", "Grote zaal", { name: { from: "Grote zaal" }, defaultCapacity: { from: 150 } }],
    ]);
  });
});
