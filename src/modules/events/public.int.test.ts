import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { performanceSeat } from "@/db/schema";
import tsjb from "@/seating/fixtures/tsjb-grid.json";
import { resetDatabase, seedOrg, signInAs, takeSeats } from "@test/helpers";
import { findPublicEvent, listPublicEvents } from "./public";
import { findPublicPerformance } from "./public-performance";

// What buyers may see of events: published only, past dates marked as ended, honest availability.

const api = createApi();
const ORIGIN = "http://localhost:3000";
let admin: string;
const year = new Date().getFullYear() + 1;
const at = (day: number) => `${year}-03-${String(day).padStart(2, "0")}T20:00:00+01:00`;

function call(method: string, path: string, body?: object) {
  return api.request(`${ORIGIN}/api/v1${path}`, {
    method,
    headers: { origin: ORIGIN, cookie: admin, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}
const json = async <T = Record<string, unknown>>(res: Response | Promise<Response>) => (await (await res).json()) as T;

async function newEvent(title: string, { publish = true, free = 5 }: { publish?: boolean; free?: number } = {}) {
  const { id, slug } = await json<{ id: string; slug: string }>(call("POST", "/events", { title: { nl: title } }));
  await call("POST", `/events/${id}/ticket-types`, { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 });
  await call("POST", `/events/${id}/performances`, { startsAt: at(14), capacity: free });
  if (publish) await call("POST", `/events/${id}/status`, { status: "published" });
  return { id, slug };
}

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
});

describe("listPublicEvents", () => {
  it("lists published public events only", async () => {
    await newEvent("Peter Pan");
    await newEvent("Concept", { publish: false });
    const hidden = await newEvent("Verborgen");
    await call("PATCH", `/events/${hidden.id}`, { visibility: "unlisted" });
    const secret = await newEvent("Geheim");
    await call("PATCH", `/events/${secret.id}`, { visibility: "private" });

    const list = await listPublicEvents();
    expect(list.map((e) => e.title.nl)).toEqual(["Peter Pan"]);
    expect(list[0]).toMatchObject({ fromPriceCents: 1250, performanceCount: 1, sale: "open" });
  });

  it("keeps events whose performances are over, marked as ended and after the upcoming ones", async () => {
    await newEvent("Peter Pan");
    const over = new Date(`${year + 1}-01-01T00:00:00Z`);
    expect(await listPublicEvents(over)).toMatchObject([{ title: { nl: "Peter Pan" }, sale: "ended", performanceCount: 1 }]);
  });

  it("shows closed sales as closed", async () => {
    const { id } = await newEvent("Peter Pan");
    await call("POST", `/events/${id}/status`, { status: "closed" });
    expect((await listPublicEvents())[0]).toMatchObject({ sale: "closed" });
  });
});

describe("findPublicEvent", () => {
  it("does not show drafts or private events, and follows an old slug", async () => {
    const draft = await newEvent("Concept", { publish: false });
    expect(await findPublicEvent(draft.slug)).toBeNull();

    const secret = await newEvent("Geheim");
    await call("PATCH", `/events/${secret.id}`, { visibility: "private" });
    expect(await findPublicEvent(secret.slug)).toBeNull();

    const open = await newEvent("Peter Pan");
    await call("PATCH", `/events/${open.id}`, { slug: "peter-pan-2" });
    expect(await findPublicEvent(open.slug)).toEqual({ redirect: "peter-pan-2" });
    expect(await findPublicEvent("peter-pan-2")).toMatchObject({ slug: "peter-pan-2", status: "published" });
  });

  it("still shows the performances of an event that is over, as ended", async () => {
    const { slug } = await newEvent("Peter Pan");
    const found = (await findPublicEvent(slug, new Date(`${year + 1}-01-01T00:00:00Z`))) as {
      performances: { sale: string; availability: null }[];
    };
    expect(found.performances).toMatchObject([{ sale: "ended", availability: null }]);
  });

  it("opens an unlisted event by its link", async () => {
    const { id, slug } = await newEvent("Peter Pan");
    await call("PATCH", `/events/${id}`, { visibility: "unlisted" });
    expect(await findPublicEvent(slug)).toMatchObject({ slug });
  });

  it("tells how many places are left", async () => {
    const { slug } = await newEvent("Peter Pan", { free: 100 });
    expect(((await findPublicEvent(slug)) as { performances: { availability: string }[] }).performances[0]!.availability).toBe("available");
  });

  it("counts seats: held ones are not free, blocked ones are not for sale", async () => {
    const { id, slug } = await newEvent("Peter Pan", { publish: false, free: 5 });
    const venueId = (await json<{ id: string }>(call("POST", "/venues", { name: "Feestzaal" }))).id;
    const planId = (await json<{ id: string }>(call("POST", `/venues/${venueId}/seating-plans/import`, { format: "grid-v1", data: tsjb })))
      .id;
    const perf = (await json<{ performances: { id: string }[] }>(call("GET", `/events/${id}`))).performances[0]!;
    await call("PATCH", `/performances/${perf.id}`, { venueId, seatingPlanId: planId, capacity: null });
    await call("POST", `/events/${id}/status`, { status: "published" });

    const all = await db().select().from(performanceSeat).where(eq(performanceSeat.performanceId, perf.id));
    // Everything held except one blocked place: nothing free, but not sold out.
    await takeSeats(perf.id, "held");
    await db()
      .update(performanceSeat)
      .set({ status: "blocked", orderId: null, holdExpiresAt: null })
      .where(eq(performanceSeat.seatId, all[0]!.seatId));
    const found = (await findPublicEvent(slug)) as Awaited<ReturnType<typeof findPublicEvent>> & {
      performances: { availability: string; numbered: boolean }[];
    };
    expect(found.performances[0]).toMatchObject({ availability: "all_held", numbered: true });

    await takeSeats(perf.id, "sold");
    const sold = (await findPublicEvent(slug)) as typeof found;
    expect(sold.performances[0]!.availability).toBe("sold_out");
  });
});

describe("findPublicPerformance", () => {
  it("gives the frozen plan with seat states and the price per zone", async () => {
    const { id, slug } = await newEvent("Peter Pan", { publish: false });
    const venueId = (await json<{ id: string }>(call("POST", "/venues", { name: "Feestzaal" }))).id;
    const planId = (await json<{ id: string }>(call("POST", `/venues/${venueId}/seating-plans/import`, { format: "grid-v1", data: tsjb })))
      .id;
    const perf = (await json<{ performances: { id: string; slug: string }[] }>(call("GET", `/events/${id}`))).performances[0]!;
    await call("PATCH", `/performances/${perf.id}`, { venueId, seatingPlanId: planId, capacity: null });
    await call("POST", `/events/${id}/ticket-types`, { name: { nl: "Vrijkaart" }, pricing: "free", visibility: "box_office_only" });
    await call("POST", `/events/${id}/status`, { status: "published" });

    const page = await findPublicPerformance(slug, perf.slug);
    if (!page || "redirect" in page) throw new Error("not found");
    expect(page.plan).not.toBeNull();
    expect(page.zones.length).toBeGreaterThan(0);
    // Box-office-only types are not shown to buyers.
    expect(page.ticketTypes.map((t) => t.name.nl)).toEqual(["Volwassene"]);
    expect(page.zones[0]!.prices).toEqual([1250]);
    // Only seats that are not free are listed: none yet.
    expect(page.plan!.states).toEqual({});
    // A block reason never reaches buyers.
    expect(JSON.stringify(page)).not.toContain("blockReason");
  });

  it("follows an old slug, and hides unknown performances and hidden events", async () => {
    const { id, slug } = await newEvent("Peter Pan");
    const perf = (await json<{ performances: { slug: string }[] }>(call("GET", `/events/${id}`))).performances[0]!;
    expect(await findPublicPerformance(slug, "1999-01-01-2000")).toBeNull();
    await call("PATCH", `/events/${id}`, { slug: "peter-pan-2" });
    expect(await findPublicPerformance(slug, perf.slug)).toEqual({ redirect: "peter-pan-2" });
    await call("PATCH", `/events/${id}`, { visibility: "private" });
    expect(await findPublicPerformance("peter-pan-2", perf.slug)).toBeNull();
  });

  it("shows free seating as prices per ticket type without a plan", async () => {
    const { id, slug } = await newEvent("Peter Pan", { free: 30 });
    const perf = (await json<{ performances: { slug: string }[] }>(call("GET", `/events/${id}`))).performances[0]!;
    const page = await findPublicPerformance(slug, perf.slug);
    if (!page || "redirect" in page) throw new Error("not found");
    expect(page).toMatchObject({ plan: null, zones: [], freePlaces: 30, freePrices: [1250] });
  });
});
