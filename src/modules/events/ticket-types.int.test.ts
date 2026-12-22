import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db, POOL_SIZE } from "@/db";
import { auditLog, event } from "@/db/schema";
import { resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { SYSTEM_ACTOR } from "@/modules/audit";
import { changeEventStatus } from "@/modules/events";

describe("ticket types", () => {
  const api = createApi();
  const ORIGIN = "http://localhost:3000";

  function call(method: string, path: string, cookie?: string, body?: object) {
    return api.request(`${ORIGIN}/api/v1${path}`, {
      method,
      headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  type TT = { id: string; pricing: string; priceCents: number | null; name: { nl?: string } };

  let admin: string;
  let eventId: string;
  beforeEach(async () => {
    await resetDatabase();
    await seedOrg();
    admin = await signInAs("admin");
    eventId = ((await (await call("POST", "/events", admin, { title: { nl: "Peter Pan" } })).json()) as { id: string }).id;
  });

  const add = (body: object) => call("POST", `/events/${eventId}/ticket-types`, admin, body);
  const adult = { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 };

  describe("ticket types", () => {
    it("need events.manage", async () => {
      expect((await call("POST", `/events/${eventId}/ticket-types`, await signInAs("box_office"), adult)).status).toBe(403);
    });

    it("are added at the end and come with the event", async () => {
      await add(adult);
      const free = await add({ name: { nl: "Vrijkaart" }, pricing: "free", visibility: "box_office_only", maxPerPerformance: 20 });
      expect(free.status).toBe(201);
      const ev = (await (await call("GET", `/events/${eventId}`, admin)).json()) as { ticketTypes: TT[] };
      expect(ev.ticketTypes).toMatchObject([
        { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250, visibility: "public", maxPerPerformance: null },
        { name: { nl: "Vrijkaart" }, pricing: "free", priceCents: null, visibility: "box_office_only", maxPerPerformance: 20 },
      ]);
    });

    it("can be changed and reordered at the same time without a deadlock", async () => {
      const ids = await Promise.all(
        [add(adult), add({ ...adult, name: { nl: "Kind" } })].map(async (r) =>
          ((await r).json() as Promise<{ id: string }>).then((t) => t.id),
        ),
      );
      // The event is always locked before its ticket types, however the requests interleave.
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          Promise.resolve(
            i % 2
              ? call("PATCH", `/ticket-types/${ids[i % 2]}`, admin, { name: { nl: `Naam ${i}` } })
              : call("PUT", `/events/${eventId}/ticket-types/order`, admin, { ids: i % 4 ? ids : [...ids].reverse() }),
          ),
        ),
      );
      expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    });

    it("follow the price rules", async () => {
      const cases: [object, string][] = [
        [{ ...adult, priceCents: null }, "price_required"],
        [{ ...adult, priceCents: 0 }, "price_required"],
        [{ name: { nl: "Gratis" }, pricing: "free", priceCents: 500 }, "price_not_allowed"],
        [{ ...adult, minPerOrder: 5, maxPerOrder: 2 }, "min_above_max"],
      ];
      for (const [body, code] of cases) expect(await (await add(body)).json()).toMatchObject({ code });
      for (const body of [
        { ...adult, name: {} },
        { ...adult, priceCents: 12.5 },
        { ...adult, pricing: "pay_what_you_want" },
        { ...adult, maxPerOrder: 0 },
      ]) {
        expect((await add(body)).status).toBe(400);
      }
    });

    it("drop the price when switched to free, and check the result", async () => {
      const tt = (await (await add(adult)).json()) as TT;
      expect(await (await call("PATCH", `/ticket-types/${tt.id}`, admin, { pricing: "free" })).json()).toMatchObject({
        pricing: "free",
        priceCents: null,
      });
      expect(await (await call("PATCH", `/ticket-types/${tt.id}`, admin, { pricing: "fixed" })).json()).toMatchObject({
        code: "price_required",
      });
      expect(await (await call("PATCH", `/ticket-types/${tt.id}`, admin, { pricing: "fixed", priceCents: 800 })).json()).toMatchObject({
        priceCents: 800,
      });
    });

    it("can be reordered, with exactly the event's ticket types", async () => {
      const a = (await (await add(adult)).json()) as TT;
      const b = (await (await add({ name: { nl: "Kind" }, pricing: "fixed", priceCents: 800 })).json()) as TT;
      const res = await call("PUT", `/events/${eventId}/ticket-types/order`, admin, { ids: [b.id, a.id] });
      expect(((await res.json()) as { ticketTypes: TT[] }).ticketTypes.map((t) => t.name.nl)).toEqual(["Kind", "Volwassene"]);
      for (const ids of [[a.id], [a.id, a.id], [a.id, b.id, "0195f0c4-0000-7000-8000-000000000000"]]) {
        expect(await (await call("PUT", `/events/${eventId}/ticket-types/order`, admin, { ids })).json()).toMatchObject({
          code: "ticket_types_mismatch",
        });
      }
    });

    it("can only be deleted while the event is a draft", async () => {
      const tt = (await (await add(adult)).json()) as TT;
      await db().update(event).set({ status: "published" }).where(eq(event.id, eventId));
      expect(await (await call("DELETE", `/ticket-types/${tt.id}`, admin)).json()).toMatchObject({ code: "event_not_draft" });
      await db().update(event).set({ status: "draft" }).where(eq(event.id, eventId));
      expect((await call("DELETE", `/ticket-types/${tt.id}`, admin)).status).toBe(204);
    });

    it("are copied when the event is duplicated", async () => {
      await add(adult);
      await add({ name: { nl: "Vrijkaart" }, pricing: "free", visibility: "box_office_only" });
      const copy = (await (await call("POST", `/events/${eventId}/duplicate`, admin)).json()) as { ticketTypes: TT[] };
      expect(copy.ticketTypes.map((t) => t.name.nl)).toEqual(["Volwassene", "Vrijkaart"]);
    });

    it("go in the audit trail", async () => {
      const tt = (await (await add(adult)).json()) as TT;
      await call("PATCH", `/ticket-types/${tt.id}`, admin, { priceCents: 1400 });
      await call("PUT", `/events/${eventId}/ticket-types/order`, admin, { ids: [tt.id] });
      await call("DELETE", `/ticket-types/${tt.id}`, admin);
      const rows = await db().select().from(auditLog).orderBy(auditLog.createdAt, auditLog.id);
      expect(rows.slice(1).map((r) => [r.action, r.entityLabel])).toEqual([
        ["event.ticket_type_create", "peter-pan: Volwassene"],
        ["event.ticket_type_update", "peter-pan: Volwassene"],
        ["event.ticket_type_reorder", "peter-pan"],
        ["event.ticket_type_delete", "peter-pan: Volwassene"],
      ]);
      expect(rows[2]!.changes).toEqual({ priceCents: { from: 1250, to: 1400 } });
    });
  });

  describe("default VAT rate", () => {
    it("is 6 % until changed, one of the Belgian rates, and in the audit trail", async () => {
      expect(await (await call("GET", "/settings", admin)).json()).toMatchObject({ defaultVatRate: 6 });
      expect(await (await call("PATCH", "/settings", admin, { vatLiable: true, defaultVatRate: 21 })).json()).toMatchObject({
        vatLiable: true,
        defaultVatRate: 21,
      });
      expect((await call("PATCH", "/settings", admin, { defaultVatRate: 7 })).status).toBe(400);
      const [row] = await db().select().from(auditLog).where(eq(auditLog.action, "settings.update"));
      expect(row!.changes).toEqual({ vatLiable: { from: false, to: true }, defaultVatRate: { from: 6, to: 21 } });
    });
  });
});

describe("publish", () => {
  const api = createApi();
  const ORIGIN = "http://localhost:3000";

  function call(method: string, path: string, cookie: string, body?: object) {
    return api.request(`${ORIGIN}/api/v1${path}`, {
      method,
      headers: { origin: ORIGIN, cookie, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  let admin: string;
  let eventId: string;
  beforeEach(async () => {
    await resetDatabase();
    await seedOrg();
    admin = await signInAs("admin");
    eventId = ((await (await call("POST", "/events", admin, { title: { nl: "Peter Pan" } })).json()) as { id: string }).id;
  });

  const status = (to: string) => call("POST", `/events/${eventId}/status`, admin, { status: to });
  const nextYear = `${new Date().getFullYear() + 1}-03-14T20:00:00+01:00`;

  async function makeReady() {
    const perf = (await (await call("POST", `/events/${eventId}/performances`, admin, { startsAt: nextYear, capacity: 120 })).json()) as {
      id: string;
    };
    await call("POST", `/events/${eventId}/ticket-types`, admin, { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 });
    return perf.id;
  }

  describe("publishing", () => {
    it("is refused with a list of what is missing", async () => {
      await call("POST", `/events/${eventId}/performances`, admin, { startsAt: nextYear });
      const res = await status("published");
      expect(res.status).toBe(409);
      const body = (await res.json()) as { code: string; errors: { path: string }[] };
      expect(body.code).toBe("publish_blocked");
      expect(body.errors.map((e) => e.path)).toEqual(["performance_without_places", "no_ticket_types"]);
    });

    it("shows the checklist with warnings", async () => {
      await makeReady();
      const check = await (await call("GET", `/events/${eventId}/publish-check`, admin)).json();
      expect(check).toEqual({ problems: [], warnings: [{ code: "no_description" }, { code: "no_image" }, { code: "no_season" }] });
    });

    it("publishes a ready event and remembers when", async () => {
      await makeReady();
      const res = await status("published");
      expect(res.status).toBe(200);
      const body = (await res.json()) as { status: string; publishedAt: string };
      expect(body.status).toBe("published");
      expect(Date.now() - new Date(body.publishedAt).getTime()).toBeLessThan(60_000);
    });

    it("follows the allowed status changes", async () => {
      await makeReady();
      expect(await (await status("archived")).json()).toMatchObject({ code: "status_transition_invalid" });
      for (const [to, ok] of [
        ["published", true],
        ["published", false],
        ["closed", true],
        ["published", true],
        ["draft", true],
        ["published", true],
        ["archived", true],
        ["published", false],
        ["closed", true],
      ] as const) {
        expect((await status(to)).status, to).toBe(ok ? 200 : 409);
      }
      const rows = await db()
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, "event.status_change"))
        .orderBy(auditLog.createdAt, auditLog.id);
      expect(rows.map((r) => r.changes.status?.to)).toEqual([
        "published",
        "closed",
        "published",
        "draft",
        "published",
        "archived",
        "closed",
      ]);
    });

    it("cancels performances instead of deleting them once published", async () => {
      const perfId = await makeReady();
      await status("published");
      expect(await (await call("DELETE", `/performances/${perfId}`, admin)).json()).toMatchObject({ code: "event_not_draft" });
      expect(await (await call("PATCH", `/performances/${perfId}`, admin, { status: "cancelled" })).json()).toMatchObject({
        status: "cancelled",
      });
      // With every performance cancelled it cannot be published again.
      await status("draft");
      expect(await (await status("published")).json()).toMatchObject({ code: "publish_blocked", errors: [{ path: "no_performances" }] });
    });
  });

  describe("publishing at the same time", () => {
    it("does not wait for connections its own transaction holds", async () => {
      // As many events as the pool has connections: each publish holds one for its
      // transaction; reading the event with another one used to wait forever.
      const ids: string[] = [];
      for (let i = 0; i < POOL_SIZE; i++) {
        const id = ((await (await call("POST", "/events", admin, { title: { nl: `Voorstelling ${i}` } })).json()) as { id: string }).id;
        await call("POST", `/events/${id}/performances`, admin, { startsAt: nextYear, capacity: 120 });
        await call("POST", `/events/${id}/ticket-types`, admin, { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 });
        ids.push(id);
      }
      // Directly, not through the API: requests there arrive spread out by the session check.
      const published = await Promise.all(ids.map((id) => changeEventStatus(id, "published", SYSTEM_ACTOR)));
      expect(published.map((e) => e.status)).toEqual(ids.map(() => "published"));
    }, 20_000);
  });
});
