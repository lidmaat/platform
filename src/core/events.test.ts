import { describe, expect, it } from "vitest";
import {
  canTransition,
  checkPublish,
  nearestPerformance,
  performanceSlug,
  performanceTimesError,
  priceInZone,
  ticketTypeProblem,
  type PublishInput,
} from "./events";

describe("performanceSlug", () => {
  it("uses the start on the organization's clocks", () => {
    expect(performanceSlug(new Date("2027-03-14T19:00:00Z"), "Europe/Brussels")).toBe("2027-03-14-2000");
    expect(performanceSlug(new Date("2027-07-14T22:30:00Z"), "Europe/Brussels")).toBe("2027-07-15-0030");
  });
});

describe("nearestPerformance", () => {
  const at = (time: string) => ({ startsAt: new Date(`2026-03-14T${time}:00Z`) });
  const nearest = (now: string, ...times: string[]) => nearestPerformance(times.map(at), at(now).startsAt);

  it("is null without performances", () => {
    expect(nearest("19:30")).toBeNull();
  });

  it("takes the one that starts or started closest to now, in any order", () => {
    expect(nearest("19:30", "19:00", "21:00")).toEqual(at("19:00"));
    expect(nearest("19:30", "18:00", "19:15", "17:00")).toEqual(at("19:15"));
    expect(nearest("19:30", "22:00", "21:00", "10:00")).toEqual(at("21:00"));
  });

  it("moves on from the matinee once the evening performance is nearer", () => {
    expect(nearest("16:00", "14:00", "20:00")).toEqual(at("14:00"));
    expect(nearest("19:30", "14:00", "20:00")).toEqual(at("20:00"));
  });
});

describe("performanceTimesError", () => {
  const startsAt = new Date("2027-03-14T19:00:00Z");
  it("accepts a start alone, or with sensible doors and end", () => {
    expect(performanceTimesError({ startsAt, endsAt: null, doorsOpenAt: null })).toBeNull();
    expect(
      performanceTimesError({ startsAt, endsAt: new Date("2027-03-14T21:00:00Z"), doorsOpenAt: new Date("2027-03-14T18:30:00Z") }),
    ).toBeNull();
  });

  it("refuses an end before the start and doors after it", () => {
    expect(performanceTimesError({ startsAt, endsAt: startsAt, doorsOpenAt: null })).toBe("ends_before_start");
    expect(performanceTimesError({ startsAt, endsAt: null, doorsOpenAt: new Date("2027-03-14T19:30:00Z") })).toBe("doors_after_start");
  });
});

const base = { pricing: "fixed" as const, priceCents: 1250, minPerOrder: null, maxPerOrder: null, maxPerPerformance: null };

describe("ticketTypeProblem", () => {
  it("accepts a priced or a free ticket type", () => {
    expect(ticketTypeProblem(base)).toBeNull();
    expect(ticketTypeProblem({ ...base, pricing: "free", priceCents: null })).toBeNull();
    expect(ticketTypeProblem({ ...base, minPerOrder: 2, maxPerOrder: 2 })).toBeNull();
  });

  it("finds what does not add up", () => {
    expect(ticketTypeProblem({ ...base, priceCents: null })).toBe("price_required");
    expect(ticketTypeProblem({ ...base, priceCents: 0 })).toBe("price_required");
    expect(ticketTypeProblem({ ...base, pricing: "free" })).toBe("price_not_allowed");
    expect(ticketTypeProblem({ ...base, priceCents: 100_000_01 })).toBe("price_too_high");
    expect(ticketTypeProblem({ ...base, minPerOrder: 4, maxPerOrder: 2 })).toBe("min_above_max");
  });
});

describe("prices per zone", () => {
  it("are another price or not for sale; free ticket types can only be not for sale", () => {
    expect(ticketTypeProblem({ ...base, zonePrices: { balkon: 1000, rolstoel: null } })).toBeNull();
    expect(ticketTypeProblem({ ...base, pricing: "free", priceCents: null, zonePrices: { vip: null } })).toBeNull();
    expect(ticketTypeProblem({ ...base, pricing: "free", priceCents: null, zonePrices: { vip: 500 } })).toBe("zone_price_invalid");
    expect(ticketTypeProblem({ ...base, zonePrices: { balkon: 0 } })).toBe("zone_price_invalid");
    expect(ticketTypeProblem({ ...base, zonePrices: { balkon: 100_000_01 } })).toBe("zone_price_invalid");
  });

  it("give the price on a seat: the exception, else the own price", () => {
    const t = { priceCents: 1250, zonePrices: { balkon: 1000, rolstoel: null } };
    expect(priceInZone(t, "balkon")).toBe(1000);
    expect(priceInZone(t, "rolstoel")).toBe("unavailable");
    expect(priceInZone(t, "parterre")).toBe(1250);
    // A seat without zone, or free seating.
    expect(priceInZone(t, null)).toBe(1250);
  });
});

const now = new Date("2027-01-01T12:00:00Z");
const future = new Date("2027-03-14T19:00:00Z");
const ready: PublishInput = {
  performances: [{ id: "p1", status: "scheduled", capacity: 120, startsAt: future }],
  ticketTypes: [{ visibility: "public" }],
  hasDescription: true,
  hasImage: true,
  hasSeason: true,
  hasPaymentMethod: true,
};

describe("checkPublish", () => {
  it("passes a complete event", () => {
    expect(checkPublish(ready, now)).toEqual({ problems: [], warnings: [] });
  });

  it("blocks a paid ticket without a payment method, but not a free one", () => {
    const paid = { ...ready, hasPaymentMethod: false, ticketTypes: [{ visibility: "public" as const, priceCents: 1250 }] };
    expect(checkPublish(paid, now).problems).toEqual([{ code: "no_payment_method" }]);
    // A price only in a zone counts too.
    const zoned = {
      ...paid,
      ticketTypes: [{ visibility: "public" as const, priceCents: null, zonePrices: { balkon: 900, rolstoel: null } }],
    };
    expect(checkPublish(zoned, now).problems).toEqual([{ code: "no_payment_method" }]);
    const free = { ...paid, ticketTypes: [{ visibility: "public" as const, priceCents: null }] };
    expect(checkPublish(free, now).problems).toEqual([]);
    expect(checkPublish({ ...paid, hasPaymentMethod: true }, now).problems).toEqual([]);
  });

  it("blocks without performances, places or ticket types", () => {
    expect(checkPublish({ ...ready, performances: [], ticketTypes: [] }, now).problems).toEqual([
      { code: "no_performances" },
      { code: "no_ticket_types" },
    ]);
    const cancelledOnly = { ...ready, performances: [{ ...ready.performances[0]!, status: "cancelled" as const }] };
    expect(checkPublish(cancelledOnly, now).problems).toEqual([{ code: "no_performances" }]);
    const noPlaces = { ...ready, performances: [{ ...ready.performances[0]!, capacity: null }] };
    expect(checkPublish(noPlaces, now).problems).toEqual([{ code: "performance_without_places", performanceId: "p1" }]);
  });

  it("counts a seating plan as places, once it has no errors", () => {
    const seated = (seatingPlanReady: boolean): PublishInput => ({
      ...ready,
      performances: [{ ...ready.performances[0]!, capacity: null, seatingPlanId: "plan", seatingPlanReady }],
    });
    expect(checkPublish(seated(true), now).problems).toEqual([]);
    expect(checkPublish(seated(false), now).problems).toEqual([{ code: "seating_plan_not_ready", performanceId: "p1" }]);
  });

  it("warns about what may be intended", () => {
    const input: PublishInput = {
      performances: [{ id: "p1", status: "scheduled", capacity: 50, startsAt: new Date("2026-12-01T19:00:00Z") }],
      ticketTypes: [{ visibility: "box_office_only" }],
      hasDescription: false,
      hasImage: false,
      hasSeason: false,
      hasPaymentMethod: true,
    };
    const { problems, warnings } = checkPublish(input, now);
    expect(problems).toEqual([]);
    expect(warnings.map((w) => w.code)).toEqual([
      "performance_in_past",
      "no_public_ticket_type",
      "no_description",
      "no_image",
      "no_season",
    ]);
  });

  it("warns about an older copy of the seating plan", () => {
    const outdated = {
      ...ready,
      performances: [{ ...ready.performances[0]!, seatingPlanId: "plan", seatingPlanReady: true, seatingPlanOutdated: true }],
    };
    expect(checkPublish(outdated, now).warnings).toEqual([{ code: "seating_plan_outdated", performanceId: "p1" }]);
  });

  it("warns about a zone where no public ticket type is for sale", () => {
    const zones = [{ key: "balkon" }, { key: "parterre" }];
    const input = (ticketTypes: PublishInput["ticketTypes"]): PublishInput => ({ ...ready, zones, ticketTypes });
    // The box office ticket may be sold there; buyers online still cannot.
    expect(
      checkPublish(
        input([
          { visibility: "public", priceCents: 1500, zonePrices: { balkon: null } },
          { visibility: "box_office_only", priceCents: null, zonePrices: {} },
        ]),
        now,
      ).warnings,
    ).toEqual([{ code: "zone_not_for_sale", zoneKey: "balkon" }]);
    // One public ticket type there is enough, also a cheaper one or a free one.
    expect(
      checkPublish(
        input([
          { visibility: "public", priceCents: 1500, zonePrices: { balkon: null } },
          { visibility: "public", priceCents: null, zonePrices: {} },
        ]),
        now,
      ).warnings,
    ).toEqual([]);
  });
});

describe("canTransition", () => {
  it("follows the life of an event", () => {
    expect(canTransition("draft", "published")).toBe(true);
    expect(canTransition("published", "closed")).toBe(true);
    expect(canTransition("closed", "published")).toBe(true);
    expect(canTransition("published", "draft")).toBe(true);
    expect(canTransition("closed", "archived")).toBe(true);
    expect(canTransition("archived", "closed")).toBe(true);
  });

  it("refuses shortcuts", () => {
    expect(canTransition("draft", "archived")).toBe(false);
    expect(canTransition("draft", "closed")).toBe(false);
    expect(canTransition("archived", "published")).toBe(false);
    expect(canTransition("published", "published")).toBe(false);
  });
});
