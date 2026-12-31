import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { backfillPlanCounts } from "@/db/migrate";
import { auditLog, seatingPlan } from "@/db/schema";
import tsjb from "@/seating/fixtures/tsjb-grid.json";
import { emptyLayout, type Layout } from "@/seating/layout";
import { resetDatabase, seedOrg, signInAs, apiCall } from "@test/helpers";

const api = createApi();

const call = (method: string, path: string, cookie?: string, body?: object) => apiCall(api, method, path, { cookie, body });

type Plan = {
  id: string;
  name: string;
  seatCount: number;
  issueCount: number;
  revision: number;
  layout: Layout;
  issues: { code: string }[];
};

let admin: string;
let venueId: string;
beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  venueId = ((await (await call("POST", "/venues", admin, { name: "Theaterzaal" })).json()) as { id: string }).id;
});

const importTsjb = async () =>
  (await (await call("POST", `/venues/${venueId}/seating-plans/import`, admin, { format: "grid-v1", data: tsjb })).json()) as Plan;

/** A plan with one long row: `seats` seats, for size tests. */
function bigLayout(seats: number): Layout {
  return {
    ...emptyLayout(10_000, 10_000),
    sections: [
      {
        key: "s",
        label: { nl: "Zaal" },
        groups: Array.from({ length: Math.ceil(seats / 50) }, (_, r) => ({
          kind: "row" as const,
          key: `r${r}`,
          label: String(r + 1),
          seats: Array.from({ length: 50 }, (_, i) => ({ key: `s${r}-${i}`, label: String(i + 1), x: 10 + i * 20, y: 10 + r * 20 })),
        })),
      },
    ],
  };
}

describe("seating plans", () => {
  it("need venues.manage", async () => {
    expect((await call("GET", `/venues/${venueId}/seating-plans`)).status).toBe(401);
    expect((await call("POST", `/venues/${venueId}/seating-plans`, await signInAs("board"), { name: "X" })).status).toBe(403);
  });

  it("show their drawing to whoever chooses one for a performance (events.manage)", async () => {
    const plan = await importTsjb();
    const preview = await call("GET", `/seating-plans/${plan.id}/preview`, admin);
    expect(preview.status).toBe(200);
    expect(await preview.json()).toEqual({ id: plan.id, name: plan.name, layout: plan.layout });
    expect((await call("GET", `/seating-plans/${plan.id}/preview`, await signInAs("board"))).status).toBe(403);
    expect((await call("GET", `/seating-plans/${crypto.randomUUID()}/preview`, admin)).status).toBe(404);
  });

  it("start empty, or from the toneelschool's grid", async () => {
    const empty = (await (await call("POST", `/venues/${venueId}/seating-plans`, admin, { name: "Leeg" })).json()) as Plan;
    expect(empty).toMatchObject({ name: "Leeg", seatCount: 0, revision: 1, issues: [{ code: "no_seats" }] });
    // A new plan comes with a stage.
    expect(empty.layout.stage).toMatchObject({ shape: "arc", width: 800, depth: 300, facing: "down" });

    const imported = await importTsjb();
    expect(imported).toMatchObject({ name: "Zaalplan 1", seatCount: 116, issues: [] });
    const list = (await (await call("GET", `/venues/${venueId}/seating-plans`, admin)).json()) as { seatingPlans: Plan[] };
    expect(list.seatingPlans.map((p) => [p.name, p.seatCount])).toEqual([
      ["Leeg", 0],
      ["Zaalplan 1", 116],
    ]);
  });

  it("explain an import they cannot read", async () => {
    const res = await call("POST", `/venues/${venueId}/seating-plans/import`, admin, {
      format: "grid-v1",
      data: { info: {}, TLayout: [[["A1", "??"]]] },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "import_failed",
      errors: [
        { message: "unknown_cell", path: JSON.stringify({ row: 1, column: 2, cell: "??" }) },
        { message: "table_incomplete", path: JSON.stringify({ table: "A" }) },
      ],
    });
    // Cells that can be read, but a hall far larger than a plan can be.
    const huge = { info: {}, TLayout: Array.from({ length: 200 }, () => Array.from({ length: 20 }, () => Array(100).fill(""))) };
    const refused = await call("POST", `/venues/${venueId}/seating-plans/import`, admin, { format: "grid-v1", data: huge });
    expect(await refused.json()).toMatchObject({ code: "import_failed" });
    expect(
      await (await call("POST", `/venues/${venueId}/seating-plans/import`, admin, { format: "grid-v1", data: "nope" })).json(),
    ).toMatchObject({
      code: "import_failed",
    });
  });

  it("save the working copy only from the latest revision", async () => {
    const plan = await importTsjb();
    const layout = structuredClone(plan.layout);
    layout.sections[0]!.groups[0]!.seats[0]!.tags = ["wheelchair"];
    const saved = (await (await call("PUT", `/seating-plans/${plan.id}/layout`, admin, { revision: 1, layout })).json()) as Plan;
    expect(saved.revision).toBe(2);
    // The answer is a summary, not the layout again.
    expect(saved).not.toHaveProperty("layout");
    expect(saved.seatCount).toBe(plan.seatCount);
    const reloaded = (await (await call("GET", `/seating-plans/${plan.id}`, admin)).json()) as Plan;
    expect(reloaded.layout.sections[0]!.groups[0]!.seats[0]!.tags).toEqual(["wheelchair"]);

    // The same save again (its answer got lost): stored already.
    const again = await call("PUT", `/seating-plans/${plan.id}/layout`, admin, { revision: 1, layout });
    expect(await again.json()).toMatchObject({ revision: 2 });

    // A second editor still on revision 1.
    const stale = await call("PUT", `/seating-plans/${plan.id}/layout`, admin, { revision: 1, layout: plan.layout });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "revision_conflict" });
  });

  it("refuse what is not a plan, but keep drafts with issues", async () => {
    const plan = await importTsjb();
    expect((await call("PUT", `/seating-plans/${plan.id}/layout`, admin, { revision: 1, layout: { version: 9 } })).status).toBe(400);
    const dup = structuredClone(plan.layout);
    dup.sections[0]!.groups[1]!.seats[0]!.key = dup.sections[0]!.groups[0]!.seats[0]!.key;
    const saved = (await (await call("PUT", `/seating-plans/${plan.id}/layout`, admin, { revision: 1, layout: dup })).json()) as Plan;
    expect(saved.issueCount).toBe(1);
    const reloaded = (await (await call("GET", `/seating-plans/${plan.id}`, admin)).json()) as Plan;
    expect(reloaded.issues.map((i) => i.code)).toEqual(["duplicate_key"]);
  });

  describe("stored counts", () => {
    it("follow every save, and are what the list shows", async () => {
      const created = (await (await call("POST", `/venues/${venueId}/seating-plans`, admin, { name: "Nieuw" })).json()) as Plan;
      // A new plan has no seats yet: that is an issue.
      expect(created).toMatchObject({ seatCount: 0, issueCount: 1 });
      const list = async () =>
        ((await (await call("GET", `/venues/${venueId}/seating-plans`, admin)).json()) as { seatingPlans: Plan[] }).seatingPlans[0]!;
      expect(await list()).toMatchObject({ seatCount: 0, issueCount: 1 });

      const layout = bigLayout(50);
      await call("PUT", `/seating-plans/${created.id}/layout`, admin, { revision: 1, layout });
      // The count is the number of issues the plan itself reports.
      const issues = ((await (await call("GET", `/seating-plans/${created.id}`, admin)).json()) as Plan).issues;
      expect(issues.length).toBeGreaterThan(0);
      expect(await list()).toMatchObject({ seatCount: 50, issueCount: issues.length });
    });

    it("are filled in for plans from before they existed", async () => {
      const plan = await importTsjb();
      const bare = await importTsjb();
      // As after the migration: the columns exist, with their default.
      await db().update(seatingPlan).set({ seatCount: 0, issueCount: 0 });
      expect(await backfillPlanCounts()).toBe(2);
      const rows = await db().select().from(seatingPlan);
      expect(rows.map((r) => r.id).sort()).toEqual([plan.id, bare.id].sort());
      expect(rows.every((r) => r.seatCount === plan.seatCount && r.issueCount === 0)).toBe(true);
      // Nothing left to do the second time.
      expect(await backfillPlanCounts()).toBe(0);
    });
  });

  it("take big plans (more than the usual 100 KB)", async () => {
    const plan = (await (await call("POST", `/venues/${venueId}/seating-plans`, admin, { name: "Groot" })).json()) as Plan;
    const layout = bigLayout(5000);
    expect(JSON.stringify(layout).length).toBeGreaterThan(200_000);
    const res = await call("PUT", `/seating-plans/${plan.id}/layout`, admin, { revision: 1, layout });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Plan).seatCount).toBe(5000);
  });

  it("are renamed and deleted; the venue cannot be deleted while it has plans", async () => {
    const plan = await importTsjb();
    expect(await (await call("PATCH", `/seating-plans/${plan.id}`, admin, { name: "Cabaretopstelling" })).json()).toMatchObject({
      name: "Cabaretopstelling",
    });
    expect(await (await call("DELETE", `/venues/${venueId}`, admin)).json()).toMatchObject({ code: "venue_in_use" });
    expect((await call("DELETE", `/seating-plans/${plan.id}`, admin)).status).toBe(204);
    expect((await call("GET", `/seating-plans/${plan.id}`, admin)).status).toBe(404);

    const rows = await db().select().from(auditLog).where(eq(auditLog.entityType, "seating_plan")).orderBy(auditLog.createdAt, auditLog.id);
    expect(rows.map((r) => r.action)).toEqual(["venue.seating_plan_create", "venue.seating_plan_rename", "venue.seating_plan_delete"]);
    expect(rows[0]!.changes).toEqual({ name: { to: "Zaalplan 1" }, source: { to: "import" }, seatCount: { to: 116 } });
  });

  it("are not added to an archived venue", async () => {
    await call("PATCH", `/venues/${venueId}`, admin, { archived: true });
    expect(await (await call("POST", `/venues/${venueId}/seating-plans`, admin, { name: "X" })).json()).toMatchObject({
      code: "venue_not_found",
    });
  });
});
