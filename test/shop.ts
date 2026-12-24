import { eq } from "drizzle-orm";
import { expect } from "vitest";
import { createApi } from "@/api/app";
import { db } from "@/db";
import { performanceSeat, seat } from "@/db/schema";
import { emptyLayout } from "@/seating/layout";
import { apiCall } from "./helpers";

// A small shop for tests of buying: a published event on a row of six seats, set up through the
// staff API like a person would.

const year = new Date().getFullYear() + 1;

export type TicketTypeBody = {
  name: object;
  pricing: "fixed" | "free";
  priceCents?: number;
  visibility?: string;
  maxPerOrder?: number;
  minPerOrder?: number;
};

export function staffCaller(cookie: string) {
  const api = createApi();
  return async <T = Record<string, unknown>>(method: string, path: string, body?: object): Promise<{ status: number; body: T }> => {
    const res = await apiCall(api, method, path, { cookie, body });
    return { status: res.status, body: (await res.json()) as T };
  };
}

/** A plan with one row of six seats side by side (A1–A6); gives its id. */
export async function rowPlan(cookie: string, venueId: string): Promise<string> {
  const call = staffCaller(cookie);
  const plan = (await call<{ id: string; revision: number }>("POST", `/venues/${venueId}/seating-plans`, { name: "Rij" })).body;
  const layout = emptyLayout();
  layout.sections = [
    {
      key: "s",
      label: {},
      groups: [
        {
          kind: "row",
          key: "r",
          label: "A",
          seats: Array.from({ length: 6 }, (_, i) => ({ key: `a${i + 1}`, label: String(i + 1), x: 200 + i * 52, y: 600 })),
        },
      ],
    },
  ] as typeof layout.sections;
  expect((await call("PUT", `/seating-plans/${plan.id}/layout`, { revision: plan.revision, layout })).status).toBe(200);
  return plan.id;
}

/** A published event on a row of six seats (A1–A6), with the given ticket types (default: Volwassene € 12,50). */
export async function publishedRowEvent(
  cookie: string,
  types: TicketTypeBody[] = [{ name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 }],
) {
  const call = staffCaller(cookie);
  const venueId = (await call<{ id: string }>("POST", "/venues", { name: `Zaal ${Math.random()}` })).body.id;
  const planId = await rowPlan(cookie, venueId);
  const created = (await call<{ id: string; slug: string }>("POST", "/events", { title: { nl: `Peter Pan ${Math.random()}` } })).body;
  const typeIds: string[] = [];
  for (const body of types) typeIds.push((await call<{ id: string }>("POST", `/events/${created.id}/ticket-types`, body)).body.id);
  const performanceId = (
    await call<{ id: string }>("POST", `/events/${created.id}/performances`, {
      startsAt: `${year}-03-14T20:00:00+01:00`,
      venueId,
      seatingPlanId: planId,
    })
  ).body.id;
  expect((await call("POST", `/events/${created.id}/status`, { status: "published" })).status).toBe(200);
  return { eventId: created.id, eventSlug: created.slug, performanceId, typeIds };
}

/** The keys of the seats of a performance, in plan order. */
export const seatKeysOf = async (performanceId: string) =>
  (
    await db()
      .select({ key: seat.seatKey })
      .from(performanceSeat)
      .innerJoin(seat, eq(seat.id, performanceSeat.seatId))
      .where(eq(performanceSeat.performanceId, performanceId))
      .orderBy(seat.sortOrder)
  ).map((r) => r.key);
