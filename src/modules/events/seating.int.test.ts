import { count, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { auditLog, performance, performanceSeat, seat, seatingPlanVersion, ticketType } from "@/db/schema";
import { setPlaces } from "@/modules/orders";
import { standingOfPerformance } from "@/modules/events/places";
import tsjb from "@/seating/fixtures/tsjb-grid.json";
import { type Layout } from "@/seating/layout";
import { resetDatabase, seedOrg, signInAs, takeSeats, apiCall, json } from "@test/helpers";

// A seating plan per performance, frozen when the event is published.

const api = createApi();

const call = (method: string, path: string, cookie: string, body?: object) => apiCall(api, method, path, { cookie, body });

type Perf = { id: string; capacity: number | null; seatingPlanId: string | null; seatingPlanVersionId: string | null };
type Plan = { id: string; revision: number; layout: Layout };

let admin: string;
let venueId: string;
let planId: string;
const year = new Date().getFullYear() + 1;
const at = (day: number) => `${year}-03-${String(day).padStart(2, "0")}T20:00:00+01:00`;

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  venueId = (await json<{ id: string }>(call("POST", "/venues", admin, { name: "Feestzaal", defaultCapacity: 120 }))).id;
  planId = (await json<Plan>(call("POST", `/venues/${venueId}/seating-plans/import`, admin, { format: "grid-v1", data: tsjb }))).id;
});

async function newEvent(title = "Peter Pan") {
  const id = (await json<{ id: string }>(call("POST", "/events", admin, { title: { nl: title } }))).id;
  await call("POST", `/events/${id}/ticket-types`, admin, { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 });
  return id;
}
const addPerformance = (eventId: string, body: object) => json<Perf>(call("POST", `/events/${eventId}/performances`, admin, body));
const publish = (eventId: string) => call("POST", `/events/${eventId}/status`, admin, { status: "published" });
const seatsOf = async (performanceId: string) =>
  (await db().select({ n: count() }).from(performanceSeat).where(eq(performanceSeat.performanceId, performanceId)))[0]!.n;

describe("choosing a seating plan", () => {
  it("is done once: the other performances in that venue get it, without the venue's capacity", async () => {
    const eventId = await newEvent();
    const first = await addPerformance(eventId, { startsAt: at(14), venueId });
    const second = await addPerformance(eventId, { startsAt: at(15), venueId });
    expect(first.capacity).toBe(120);

    const chosen = await json<Perf>(call("PATCH", `/performances/${first.id}`, admin, { seatingPlanId: planId }));
    expect(chosen).toMatchObject({ seatingPlanId: planId, seatingPlanVersionId: null, capacity: null });
    const event = await json<{ performances: Perf[] }>(call("GET", `/events/${eventId}`, admin));
    expect(event.performances.find((p) => p.id === second.id)).toMatchObject({ seatingPlanId: planId, capacity: null });

    // A new performance in that venue takes it too, without free places (not sold next to seats).
    expect(await addPerformance(eventId, { startsAt: at(16), venueId })).toMatchObject({ seatingPlanId: planId, capacity: null });
    const standing = await call("POST", `/events/${eventId}/performances`, admin, { startsAt: at(17), venueId, capacity: 30 });
    expect((await json<{ code: string }>(standing)).code).toBe("capacity_with_plan");
    // Another venue drops the plan. That leaves no capacity: it has to be said, or the date would sell without a limit.
    const elsewhere = (await json<{ id: string }>(call("POST", "/venues", admin, { name: "Kerk" }))).id;
    const move = (body: object) => call("PATCH", `/performances/${second.id}`, admin, { venueId: elsewhere, ...body });
    expect(await json(move({}))).toMatchObject({ code: "capacity_required" });
    expect(await json<Perf>(move({ capacity: 40 }))).toMatchObject({ seatingPlanId: null, capacity: 40 });
  });

  it("only takes a plan of the performance's venue", async () => {
    const eventId = await newEvent();
    const elsewhere = (await json<{ id: string }>(call("POST", "/venues", admin, { name: "Kerk" }))).id;
    const res = await call("POST", `/events/${eventId}/performances`, admin, {
      startsAt: at(14),
      venueId: elsewhere,
      seatingPlanId: planId,
    });
    expect(res.status).toBe(400);
    expect((await json<{ code: string }>(res)).code).toBe("seating_plan_other_venue");
    const unknown = await call("POST", `/events/${eventId}/performances`, admin, {
      startsAt: at(14),
      venueId,
      seatingPlanId: crypto.randomUUID(),
    });
    expect((await json<{ code: string }>(unknown)).code).toBe("seating_plan_invalid");
  });
});

describe("publishing with a seating plan", () => {
  it("counts the plan as places and freezes it: one copy, its seats, a status per seat per performance", async () => {
    const eventId = await newEvent();
    const first = await addPerformance(eventId, { startsAt: at(14), venueId, seatingPlanId: planId });
    const second = await addPerformance(eventId, { startsAt: at(15), venueId });
    expect((await json<{ problems: unknown[] }>(call("GET", `/events/${eventId}/publish-check`, admin))).problems).toEqual([]);

    expect((await publish(eventId)).status).toBe(200);
    const { performances } = await json<{ performances: Perf[] }>(call("GET", `/events/${eventId}`, admin));
    const versionId = performances[0]!.seatingPlanVersionId;
    expect(versionId).toBeTruthy();
    expect(performances.map((p) => p.seatingPlanVersionId)).toEqual([versionId, versionId]);
    const [version] = await db().select().from(seatingPlanVersion).where(eq(seatingPlanVersion.id, versionId!));
    expect(version).toMatchObject({ version: 1, seatCount: 116, revision: 1 });
    expect((await db().select({ n: count() }).from(seat).where(eq(seat.seatingPlanVersionId, versionId!)))[0]!.n).toBe(116);
    expect(await seatsOf(first.id)).toBe(116);
    expect(await seatsOf(second.id)).toBe(116);
    const [j5] = await db().select().from(seat).where(eq(seat.seatKey, "J5"));
    expect(j5).toMatchObject({ groupKind: "table", groupLabel: "J", label: "J5" });
    const audit = await db().select().from(auditLog).where(eq(auditLog.action, "venue.seating_plan_freeze"));
    expect(audit).toHaveLength(1);
  });

  it("keeps the frozen copy when the plan is edited; the next event gets a new copy, an unchanged plan is shared", async () => {
    const first = await newEvent("Peter Pan");
    await addPerformance(first, { startsAt: at(14), venueId, seatingPlanId: planId });
    await publish(first);
    const plan = await json<Plan>(call("GET", `/seating-plans/${planId}`, admin));
    const layout = structuredClone(plan.layout);
    layout.sections[0]!.groups[0]!.seats.pop();
    expect((await call("PUT", `/seating-plans/${planId}/layout`, admin, { revision: plan.revision, layout })).status).toBe(200);

    const second = await newEvent("Alice");
    await addPerformance(second, { startsAt: at(20), venueId, seatingPlanId: planId });
    await publish(second);
    const third = await newEvent("Pinokkio");
    await addPerformance(third, { startsAt: at(27), venueId, seatingPlanId: planId });
    await publish(third);

    const versions = await db().select().from(seatingPlanVersion).orderBy(seatingPlanVersion.version);
    expect(versions.map((v) => [v.version, v.seatCount])).toEqual([
      [1, 116],
      [2, 115],
    ]);
    const versionOf = async (eventId: string) =>
      (await json<{ performances: Perf[] }>(call("GET", `/events/${eventId}`, admin))).performances[0]!.seatingPlanVersionId;
    expect(await versionOf(first)).toBe(versions[0]!.id);
    expect(await versionOf(second)).toBe(versions[1]!.id);
    expect(await versionOf(third)).toBe(versions[1]!.id);
    // A plan with frozen copies stays.
    expect((await call("DELETE", `/seating-plans/${planId}`, admin)).status).toBe(409);
  });

  it("is refused while the plan has errors", async () => {
    const empty = (await json<{ id: string }>(call("POST", `/venues/${venueId}/seating-plans`, admin, { name: "Leeg" }))).id;
    const eventId = await newEvent();
    const perf = await addPerformance(eventId, { startsAt: at(14), venueId, seatingPlanId: empty });
    const res = await publish(eventId);
    expect(res.status).toBe(409);
    expect((await json<{ errors: { path: string; message: string }[] }>(res)).errors).toEqual([
      { path: "seating_plan_not_ready", message: perf.id },
    ]);
  });

  it("freezes a plan chosen after publishing at once, and then keeps it", async () => {
    const eventId = await newEvent();
    const free = await addPerformance(eventId, { startsAt: at(14), capacity: 50 });
    await publish(eventId);
    const later = await addPerformance(eventId, { startsAt: at(15), venueId, seatingPlanId: planId });
    expect(later.seatingPlanVersionId).toBeTruthy();
    expect(await seatsOf(later.id)).toBe(116);
    expect(await seatsOf(free.id)).toBe(0);

    // Other changes keep the copy.
    expect(await json<Perf>(call("PATCH", `/performances/${later.id}`, admin, { label: { nl: "Matinee" } }))).toMatchObject({
      seatingPlanVersionId: later.seatingPlanVersionId,
    });
    // Another plan (nothing sold): a new copy; a plan with errors is refused.
    const other = (await json<{ id: string }>(call("POST", `/venues/${venueId}/seating-plans`, admin, { name: "Ander" }))).id;
    const res = await call("PATCH", `/performances/${later.id}`, admin, { seatingPlanId: other });
    expect(res.status).toBe(409);
    expect((await json<{ code: string }>(res)).code).toBe("seating_plan_not_ready");
    expect(await seatsOf(later.id)).toBe(116);
    // Sold seats keep the plan.
    await takeSeats(later.id, "sold");
    const sold = await call("PATCH", `/performances/${later.id}`, admin, { venueId: null });
    expect((await json<{ code: string }>(sold)).code).toBe("seating_plan_frozen");
  });
});

describe("prices per zone (11b)", () => {
  type TicketType = { id: string; pricing: string; priceCents: number | null; zonePrices: Record<string, number | null> };

  /** The plan with a second zone: the first table becomes the balcony. */
  async function withBalcony() {
    const plan = await json<Plan>(call("GET", `/seating-plans/${planId}`, admin));
    const layout = structuredClone(plan.layout);
    layout.zones.push({ key: "balkon", name: { nl: "Balkon" }, color: "#b45309" });
    const first = layout.sections[0]!.groups[0];
    first!.seats = first!.seats.map((s) => ({ ...s, zone: "balkon" }));
    expect((await call("PUT", `/seating-plans/${planId}/layout`, admin, { revision: plan.revision, layout })).status).toBe(200);
    return first!.seats.length;
  }

  it("lists the event's zones from its plans, and keeps another price or not for sale per ticket type", async () => {
    const balcony = await withBalcony();
    const eventId = await newEvent();
    await addPerformance(eventId, { startsAt: at(14), venueId, seatingPlanId: planId });
    const event = await json<{ zones: { key: string; seatCount: number }[]; ticketTypes: TicketType[] }>(
      call("GET", `/events/${eventId}`, admin),
    );
    expect(event.zones.map((z) => [z.key, z.seatCount])).toEqual([
      ["standaard", 116 - balcony],
      ["balkon", balcony],
    ]);

    const adult = event.ticketTypes[0];
    const res = await call("PATCH", `/ticket-types/${adult!.id}`, admin, { zonePrices: { balkon: 900 } });
    expect(await json<TicketType>(res)).toMatchObject({ priceCents: 1250, zonePrices: { balkon: 900 } });
    const wheelchair = await json<TicketType>(
      call("POST", `/events/${eventId}/ticket-types`, admin, { name: { nl: "Vrijkaart" }, pricing: "free", zonePrices: { balkon: null } }),
    );
    expect(wheelchair.zonePrices).toEqual({ balkon: null });
    // A free ticket type has no price, also not per zone.
    const priced = await call("PATCH", `/ticket-types/${wheelchair.id}`, admin, { zonePrices: { balkon: 500 } });
    expect(priced.status).toBe(400);
    expect((await json<{ code: string }>(priced)).code).toBe("zone_price_invalid");
    // Becoming free drops the prices per zone, "not for sale" stays.
    await call("PATCH", `/ticket-types/${adult!.id}`, admin, { zonePrices: { balkon: 900, standaard: null } });
    expect(await json<TicketType>(call("PATCH", `/ticket-types/${adult!.id}`, admin, { pricing: "free" }))).toMatchObject({
      priceCents: null,
      zonePrices: { standaard: null },
    });

    // A copy of the event keeps them.
    const copy = await json<{ ticketTypes: TicketType[] }>(call("POST", `/events/${eventId}/duplicate`, admin));
    expect(copy.ticketTypes.map((t) => t.zonePrices)).toEqual([{ standaard: null }, { balkon: null }]);
  });
});

describe("blocking and renewing (11c)", () => {
  it("lets seats be blocked before publishing", async () => {
    const eventId = await newEvent();
    const perf = await addPerformance(eventId, { startsAt: at(14), venueId, seatingPlanId: planId });
    const res = await call("POST", `/performances/${perf.id}/seats/block`, admin, { seatKeys: ["J5"] });
    expect(res.status).toBe(200);
    const view = await json<{ frozen: boolean; seats: { key: string; status: string }[] }>(
      call("GET", `/performances/${perf.id}/seats`, admin),
    );
    expect(view.frozen).toBe(true);
    expect(view.seats.find((s) => s.key === "J5")?.status).toBe("blocked");
  });

  type Seats = { frozen: boolean; outdated: boolean; seats: { key: string; status: string; blockReason: string | null }[] };
  const seatsView = (id: string) => json<Seats>(call("GET", `/performances/${id}/seats`, admin));

  async function published() {
    const eventId = await newEvent();
    const perf = await addPerformance(eventId, { startsAt: at(14), venueId, seatingPlanId: planId });
    expect((await seatsView(perf.id)).frozen).toBe(false);
    await publish(eventId);
    return perf.id;
  }

  it("warns in the checklist when publishing again would keep an older copy", async () => {
    const id = await published();
    const { eventId } = (await db().select({ eventId: performance.eventId }).from(performance).where(eq(performance.id, id)))[0]!;
    await call("POST", `/events/${eventId}/status`, admin, { status: "draft" });
    const check = () =>
      json<{ warnings: { code: string; performanceId?: string }[] }>(call("GET", `/events/${eventId}/publish-check`, admin));
    expect((await check()).warnings.map((w) => w.code)).not.toContain("seating_plan_outdated");

    const plan = await json<Plan>(call("GET", `/seating-plans/${planId}`, admin));
    await call("PUT", `/seating-plans/${planId}/layout`, admin, { revision: plan.revision, layout: plan.layout });
    expect((await check()).warnings).toContainEqual({ code: "seating_plan_outdated", performanceId: id });
    // Renewing takes the plan as it is now.
    await publish(eventId);
    await call("POST", `/performances/${id}/seats/renew`, admin);
    expect((await check()).warnings.map((w) => w.code)).not.toContain("seating_plan_outdated");
  });

  it("warns about a zone where no public ticket type is for sale", async () => {
    const id = await published();
    const { eventId } = (await db().select({ eventId: performance.eventId }).from(performance).where(eq(performance.id, id)))[0]!;
    const [type] = (await json<{ ticketTypes: { id: string }[] }>(call("GET", `/events/${eventId}`, admin))).ticketTypes;
    await call("PATCH", `/ticket-types/${type!.id}`, admin, { zonePrices: { standaard: null } });
    const check = await json<{ warnings: object[] }>(call("GET", `/events/${eventId}/publish-check`, admin));
    expect(check.warnings).toContainEqual({ code: "zone_not_for_sale", zoneKey: "standaard" });
  });

  it("blocks and releases seats, with a reason", async () => {
    const id = await published();
    const blocked = await json(
      call("POST", `/performances/${id}/seats/block`, admin, { seatKeys: ["J5", "J6", "nope"], reason: "camera" }),
    );
    expect(blocked).toEqual({ changed: 2, skipped: 1, singles: 0 });
    const view = await seatsView(id);
    expect(view.seats.filter((s) => s.status === "blocked")).toEqual([
      { key: "J5", status: "blocked", blockReason: "camera" },
      { key: "J6", status: "blocked", blockReason: "camera" },
    ]);
    expect(await json(call("POST", `/performances/${id}/seats/unblock`, admin, { seatKeys: ["J5"] }))).toEqual({
      changed: 1,
      skipped: 0,
      singles: 0,
    });
    expect((await seatsView(id)).seats.filter((s) => s.status === "blocked").map((s) => s.key)).toEqual(["J6"]);
    const actions = (await db().select({ action: auditLog.action }).from(auditLog)).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["event.seats_block", "event.seats_unblock"]));
  });

  it("renews to the plan as it is now, keeping blocks on seats that still exist", async () => {
    const id = await published();
    await call("POST", `/performances/${id}/seats/block`, admin, { seatKeys: ["A1", "J5"], reason: "techniek" });
    await call("POST", `/performances/${id}/seats/block`, admin, { seatKeys: ["J6"], reason: "pers" });
    await call("POST", `/performances/${id}/seats/block`, admin, { seatKeys: ["J7"] });
    expect((await seatsView(id)).outdated).toBe(false);
    // Table A goes from the plan.
    const plan = await json<Plan>(call("GET", `/seating-plans/${planId}`, admin));
    const layout = structuredClone(plan.layout);
    const a = layout.sections[0]!.groups.findIndex((g) => g.label === "A");
    const removed = layout.sections[0]!.groups[a]!.seats.length;
    layout.sections[0]!.groups.splice(a, 1);
    await call("PUT", `/seating-plans/${planId}/layout`, admin, { revision: plan.revision, layout });
    expect((await seatsView(id)).outdated).toBe(true);

    expect(await json(call("POST", `/performances/${id}/seats/renew`, admin))).toEqual({ droppedBlocks: 1 });
    const view = await seatsView(id);
    expect(view).toMatchObject({ frozen: true, outdated: false });
    expect(view.seats).toHaveLength(116 - removed);
    // Each with its own reason, also none.
    expect(view.seats.filter((s) => s.status === "blocked").sort((a, b) => a.key.localeCompare(b.key))).toEqual([
      { key: "J5", status: "blocked", blockReason: "techniek" },
      { key: "J6", status: "blocked", blockReason: "pers" },
      { key: "J7", status: "blocked", blockReason: null },
    ]);
    // Not once a seat is sold.
    await takeSeats(id, "sold");
    expect((await json<{ code: string }>(call("POST", `/performances/${id}/seats/renew`, admin))).code).toBe("seats_taken");
  });

  it("keeps the blocks of a cancelled date", async () => {
    const id = await published();
    await call("POST", `/performances/${id}/seats/block`, admin, { seatKeys: ["A1"], reason: "techniek" });
    await db().update(performance).set({ status: "cancelled" }).where(eq(performance.id, id));
    expect((await json<{ code: string }>(call("POST", `/performances/${id}/seats/renew`, admin))).code).toBe("seating_not_frozen");
    expect((await seatsView(id)).seats.filter((s) => s.status === "blocked")).toHaveLength(1);
  });
});

describe("deleting a seating plan", () => {
  const deletePlan = () => call("DELETE", `/seating-plans/${planId}`, admin);
  const versions = async () =>
    (await db().select({ n: count() }).from(seatingPlanVersion).where(eq(seatingPlanVersion.seatingPlanId, planId)))[0]!.n;

  it("is refused while a performance has chosen it, frozen or not", async () => {
    const eventId = await newEvent();
    await addPerformance(eventId, { startsAt: at(14), venueId, seatingPlanId: planId });
    const draft = await deletePlan();
    expect(draft.status).toBe(409);
    expect((await json<{ code: string }>(draft)).code).toBe("seating_plan_in_use");

    expect((await publish(eventId)).status).toBe(200);
    expect((await deletePlan()).status).toBe(409);
    expect(await versions()).toBe(1);
  });

  it("works again once the event that froze it is gone, with its frozen copies", async () => {
    const eventId = await newEvent();
    await addPerformance(eventId, { startsAt: at(14), venueId, seatingPlanId: planId });
    expect((await publish(eventId)).status).toBe(200);
    expect((await call("POST", `/events/${eventId}/status`, admin, { status: "draft" })).status).toBe(200);
    expect((await call("DELETE", `/events/${eventId}`, admin)).status).toBe(204);
    expect(await versions()).toBe(1);

    expect((await deletePlan()).status).toBe(204);
    expect(await versions()).toBe(0);
    expect((await db().select({ n: count() }).from(seat))[0]!.n).toBe(0);
  });
});

describe("the database itself", () => {
  it("refuses a performance with a frozen copy of another plan than its own", async () => {
    const first = await addPerformance(await newEvent(), { startsAt: at(14), venueId, seatingPlanId: planId });
    const otherPlan = (
      await json<Plan>(call("POST", `/venues/${venueId}/seating-plans/import`, admin, { format: "grid-v1", name: "Ander", data: tsjb }))
    ).id;
    const otherEvent = await newEvent("Pinokkio");
    await addPerformance(otherEvent, { startsAt: at(15), venueId, seatingPlanId: otherPlan });
    expect((await publish(otherEvent)).status).toBe(200);
    const [copy] = await db()
      .select({ id: seatingPlanVersion.id })
      .from(seatingPlanVersion)
      .where(eq(seatingPlanVersion.seatingPlanId, otherPlan));

    const mixUp = db().update(performance).set({ seatingPlanVersionId: copy!.id }).where(eq(performance.id, first.id));
    await expect(mixUp).rejects.toMatchObject({ cause: { constraint: "performance_seating_plan_version_fk" } });
  });
});

describe("free places next to a seating plan", () => {
  it("are refused: they are not sold there", async () => {
    const eventId = await newEvent();
    const add = await call("POST", `/events/${eventId}/performances`, admin, {
      startsAt: at(14),
      venueId,
      seatingPlanId: planId,
      capacity: 20,
    });
    expect([add.status, (await json<{ code: string }>(add)).code]).toEqual([400, "capacity_with_plan"]);
    const perf = await addPerformance(eventId, { startsAt: at(14), venueId, seatingPlanId: planId });
    const patch = await call("PATCH", `/performances/${perf.id}`, admin, { capacity: 20 });
    expect([patch.status, (await json<{ code: string }>(patch)).code]).toEqual([400, "capacity_with_plan"]);
  });

  it("do not keep a sold-out date available, and an old one goes at the next change", async () => {
    const eventId = await newEvent();
    const perf = await addPerformance(eventId, { startsAt: at(14), venueId, seatingPlanId: planId });
    expect((await publish(eventId)).status).toBe(200);
    // Saved before this rule existed.
    await db().update(performance).set({ capacity: 20 }).where(eq(performance.id, perf.id));
    await takeSeats(perf.id, "sold");
    expect((await standingOfPerformance(db(), perf.id)).availability).toBe("sold_out");

    expect(await json<Perf>(call("PATCH", `/performances/${perf.id}`, admin, { label: { nl: "Matinee" } }))).toMatchObject({
      capacity: null,
    });
  });
});

describe("a date with free places taken", () => {
  /** A published event with two free-seating dates in the venue, a place of the first one in a basket. */
  async function sold() {
    const eventId = await newEvent();
    const first = await addPerformance(eventId, { startsAt: at(14), venueId, seatingPlanId: null });
    const second = await addPerformance(eventId, { startsAt: at(15), venueId, seatingPlanId: null });
    expect((await publish(eventId)).status).toBe(200);
    const [type] = await db().select().from(ticketType);
    await setPlaces({ token: null, performanceId: first.id, ticketTypeId: type!.id, quantity: 1 });
    return { first, second };
  }
  const planOf = async (id: string) => (await db().select().from(performance).where(eq(performance.id, id)))[0]!;

  it("gets no seating plan", async () => {
    const { first } = await sold();
    const res = await call("PATCH", `/performances/${first.id}`, admin, { seatingPlanId: planId });
    expect([res.status, (await json<{ code: string }>(res)).code]).toEqual([409, "performance_places_sold"]);
    expect(await seatsOf(first.id)).toBe(0);
  });

  it("keeps at least as many free places as are taken", async () => {
    const { first } = await sold();
    const [type] = await db().select().from(ticketType);
    await setPlaces({ token: null, performanceId: first.id, ticketTypeId: type!.id, quantity: 2 });

    const tooFew = await call("PATCH", `/performances/${first.id}`, admin, { capacity: 1 });
    expect(tooFew.status).toBe(409);
    expect(await json(tooFew)).toMatchObject({ code: "capacity_below_taken", errors: [{ path: "capacity", message: "3" }] });
    expect(await planOf(first.id)).toMatchObject({ capacity: 120 });

    // Empty = unlimited: always enough. Back to a number still counts what is taken.
    expect((await call("PATCH", `/performances/${first.id}`, admin, { capacity: null })).status).toBe(200);
    const back = await call("PATCH", `/performances/${first.id}`, admin, { capacity: 2 });
    expect((await json<{ code: string }>(back)).code).toBe("capacity_below_taken");
    expect((await call("PATCH", `/performances/${first.id}`, admin, { capacity: 3 })).status).toBe(200);
    expect(await planOf(first.id)).toMatchObject({ capacity: 3 });
  });

  it("keeps its free places when another date gets a plan", async () => {
    const { first, second } = await sold();
    expect((await call("PATCH", `/performances/${second.id}`, admin, { seatingPlanId: planId })).status).toBe(200);
    expect(await seatsOf(second.id)).toBeGreaterThan(0);
    expect(await planOf(first.id)).toMatchObject({ seatingPlanId: null, capacity: 120 });
  });
});
