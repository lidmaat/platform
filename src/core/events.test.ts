import { describe, expect, it } from "vitest";
import {
  buyersCanOpen,
  atPriceNow,
  chooseSeatType,
  earlyPriceOn,
  familySeats,
  canTransition,
  checkPublish,
  entryWindow,
  soldUntil,
  isOver,
  passOnSale,
  nearestPerformance,
  performanceSlug,
  performanceTimesError,
  priceInZone,
  soldOn,
  ticketTypeProblem,
  ticketUsedUp,
  type PublishInput,
  saleEndOf,
  timeSlots,
} from "./events";

describe("buyersCanOpen", () => {
  it("opens published and closed events, by link too, never private ones", () => {
    const open = (status: Parameters<typeof buyersCanOpen>[0]["status"], visibility: "public" | "unlisted" | "private" = "public") =>
      buyersCanOpen({ status, visibility });
    expect([open("published"), open("closed"), open("published", "unlisted")]).toEqual([true, true, true]);
    expect([open("draft"), open("archived"), open("published", "private")]).toEqual([false, false, false]);
  });
});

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

describe("the early price", () => {
  const until = new Date("2027-03-01T00:00:00Z");
  const early = { earlyPriceCents: 1000, earlyZonePrices: {}, earlyUntil: until, earlyQuantity: null };
  const before = new Date("2027-02-28T23:59:59Z");

  it("counts until its date, that moment itself not anymore", () => {
    expect(earlyPriceOn(early, 999, before)).toBe(true);
    expect(earlyPriceOn(early, 0, until)).toBe(false);
  });

  it("counts for the first tickets: the last one still gets it, the next one not", () => {
    const first = { ...early, earlyUntil: null, earlyQuantity: 50 };
    expect(earlyPriceOn(first, 49, until)).toBe(true);
    expect(earlyPriceOn(first, 50, until)).toBe(false);
  });

  it("ends with whichever comes first when it has both", () => {
    const both = { ...early, earlyQuantity: 50 };
    expect(earlyPriceOn(both, 49, before)).toBe(true);
    expect(earlyPriceOn(both, 50, before)).toBe(false);
    expect(earlyPriceOn(both, 0, until)).toBe(false);
  });

  it("replaces the price, also in the zones that have one, and says what comes after", () => {
    const type = { ...early, earlyZonePrices: { balkon: 700 }, priceCents: 1500, zonePrices: { balkon: 900, loge: 2000, staan: null } };
    const at = atPriceNow(type, 0, before);
    expect(priceInZone(at, null)).toBe(1000);
    expect(priceInZone(at, "balkon")).toBe(700);
    expect(priceInZone(at, "loge")).toBe(2000);
    expect(priceInZone(at, "staan")).toBe("unavailable");
    expect(at.early).toEqual({ until, limited: false, regularCents: 1500 });
    expect(atPriceNow(type, 0, until)).toEqual({ ...type, early: null });
  });

  it("must be lower than the price, and must end", () => {
    const type = { ...base, priceCents: 1500 };
    expect(ticketTypeProblem({ ...type, ...early })).toBeNull();
    expect(ticketTypeProblem({ ...type, ...early, earlyPriceCents: 1500 })).toBe("early_price_invalid");
    expect(ticketTypeProblem({ ...type, ...early, earlyPriceCents: 0 })).toBe("early_price_invalid");
    expect(ticketTypeProblem({ ...type, ...early, earlyUntil: null })).toBe("early_price_invalid");
    expect(ticketTypeProblem({ ...type, ...early, earlyPriceCents: null })).toBe("early_price_invalid");
    expect(ticketTypeProblem({ ...type, ...early, pricing: "free", priceCents: null })).toBe("early_price_invalid");
    // A zone only has an early price when it has a price of its own, and a lower one.
    expect(ticketTypeProblem({ ...type, ...early, earlyZonePrices: { balkon: 700 } })).toBe("early_price_invalid");
    expect(ticketTypeProblem({ ...type, ...early, zonePrices: { balkon: 900 }, earlyZonePrices: { balkon: 700 } })).toBeNull();
  });
});

describe("family tickets", () => {
  const family = { performanceId: "p1", ticketTypeId: "family", persons: 3, price: 2500 };
  const adult = { performanceId: "p1", ticketTypeId: "adult", persons: 1, price: 1200 };

  it("are for 1 to 20 persons", () => {
    expect(ticketTypeProblem({ ...base, persons: 4 })).toBeNull();
    expect(ticketTypeProblem({ ...base, persons: 0 })).toBe("persons_invalid");
    expect(ticketTypeProblem({ ...base, persons: 21 })).toBe("persons_invalid");
  });

  it("share their price over their seats, to the cent", () => {
    expect(familySeats([family, adult, family, family])).toEqual({
      units: [
        { group: 0, unit: 834 },
        { group: null, unit: 1200 },
        { group: 0, unit: 833 },
        { group: 0, unit: 833 },
      ],
      incomplete: null,
    });
  });

  it("need whole families, on one date and at one price", () => {
    expect(familySeats([family, family]).incomplete).toBe("family");
    expect(familySeats([family, family, { ...family, performanceId: "p2" }]).incomplete).toBe("family");
    expect(familySeats([family, family, { ...family, price: 2000 }]).incomplete).toBe("family");
    expect(familySeats([family, family, family, family]).incomplete).toBe("family");
    const two = familySeats([family, family, family, family, family, family]);
    expect(two.incomplete).toBeNull();
    expect(two.units.map((u) => u.group)).toEqual([0, 0, 0, 1, 1, 1]);
  });

  describe("choosing one for a seat", () => {
    const seats = (types: string[], dates: string[] = []) =>
      types.map((ticketTypeId, i) => ({ ticketTypeId, performanceId: dates[i] ?? "p1" }));
    const personsOf = (id: string) => (id === "family" ? 3 : 1);
    const ids = ["adult", "child", "family"];
    const pick = (
      types: string[],
      index: number,
      id: string,
      price: (i: number, id: string) => number | null = () => 100,
      dates?: string[],
    ) => chooseSeatType(seats(types, dates), index, id, ids, personsOf, price);

    it("changes one seat for a ticket for one person", () => {
      expect(pick(["adult", "adult"], 1, "child")).toEqual(["adult", "child"]);
    });

    it("takes the next seats along, and the ones before it at the end", () => {
      expect(pick(["adult", "adult", "child", "adult"], 0, "family")).toEqual(["family", "family", "family", "adult"]);
      expect(pick(["adult", "adult", "child", "adult"], 3, "family")).toEqual(["family", "family", "child", "family"]);
    });

    it("cannot be with too few seats, on another date or at another price", () => {
      expect(pick(["adult", "adult"], 0, "family")).toBeNull();
      expect(pick(["adult", "adult", "adult"], 0, "family", undefined, ["p1", "p1", "p2"])).toBeNull();
      expect(pick(["adult", "adult", "adult"], 0, "family", (i) => (i === 2 ? 200 : 100))).toBeNull();
    });

    it("leaves other families alone", () => {
      const both = ["family", "family", "family", "adult", "adult", "adult"];
      expect(pick(both, 4, "family")).toEqual(Array(6).fill("family"));
      expect(pick(both.slice(0, 5), 4, "family")).toBeNull();
    });

    it("takes the whole family apart when one seat leaves", () => {
      expect(pick(["family", "family", "family", "adult"], 1, "child")).toEqual(["child", "child", "child", "adult"]);
      // Where the new one does not sell: the first one that does.
      const price = (i: number, id: string) => (i === 2 && id === "child" ? null : 100);
      expect(pick(["family", "family", "family"], 1, "child", price)).toEqual(["child", "child", "adult"]);
    });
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

  it("blocks without performances or ticket types", () => {
    expect(checkPublish({ ...ready, performances: [], ticketTypes: [] }, now).problems).toEqual([
      { code: "no_performances" },
      { code: "no_ticket_types" },
    ]);
    const cancelledOnly = { ...ready, performances: [{ ...ready.performances[0]!, status: "cancelled" as const }] };
    expect(checkPublish(cancelledOnly, now).problems).toEqual([{ code: "no_performances" }]);
  });

  it("warns about unlimited places, but does not block", () => {
    const unlimited = { ...ready, performances: [{ ...ready.performances[0]!, capacity: null }] };
    const check = checkPublish(unlimited, now);
    expect(check.problems).toEqual([]);
    expect(check.warnings).toContainEqual({ code: "performance_unlimited", performanceId: "p1" });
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

describe("ticket types per date", () => {
  const at = (iso: string) => new Date(iso);
  const window = (startsAt: string, entryFrom: string | null, entryUntil: string | null) =>
    entryWindow(at(startsAt), { entryFrom, entryUntil }, "Europe/Brussels");

  it("sells on every date without a list, else only on the listed ones", () => {
    const only = [{ performanceId: "p1", entryFrom: null, entryUntil: null }];
    expect(soldOn({ dates: null }, "p2")).toBe(true);
    expect(soldOn({ dates: only }, "p1")).toBe(true);
    expect(soldOn({ dates: only }, "p2")).toBe(false);
    expect(soldOn({ dates: [] }, "p1")).toBe(false);
  });

  it("sells online until the entry ends, or else until the start; never after the date is over", () => {
    const sold = (entryUntil: string | null, endsAt: string | null) =>
      soldUntil(
        { dates: [{ performanceId: "p1", entryFrom: null, entryUntil }] },
        { id: "p1", startsAt: at("2027-07-03T10:00:00Z"), endsAt: endsAt ? at(endsAt) : null, timeSlot: false },
        "Europe/Brussels",
      ).toISOString();
    expect(sold(null, null)).toBe("2027-07-03T10:00:00.000Z");
    expect(sold("17:00", null)).toBe("2027-07-03T15:00:00.000Z");
    expect(sold("02:00", "2027-07-04T00:00:00Z")).toBe("2027-07-04T00:00:00.000Z");
    expect(sold("02:00", null)).toBe("2027-07-03T16:00:00.000Z");
  });

  it("reads entry times on the clocks of the date's own day", () => {
    expect(window("2027-07-03T10:00:00Z", "12:30", "18:00")).toEqual({
      from: at("2027-07-03T10:30:00Z"),
      until: at("2027-07-03T16:00:00Z"),
    });
    expect(window("2027-07-03T10:00:00Z", null, null)).toEqual({ from: null, until: null });
  });

  it("takes an end that is not after the start of the entry as after midnight", () => {
    expect(window("2027-07-03T10:00:00Z", "18:00", "02:00").until).toEqual(at("2027-07-04T00:00:00Z"));
    // Without a start of the entry: compared with the start of the date.
    expect(window("2027-07-03T18:00:00Z", null, "01:00").until).toEqual(at("2027-07-03T23:00:00Z"));
  });

  it("warns about a date no public ticket type is sold on", () => {
    const input: PublishInput = {
      performances: ["p1", "p2"].map((id) => ({ id, status: "scheduled" as const, capacity: 10, startsAt: at("2027-07-03T10:00:00Z") })),
      ticketTypes: [{ visibility: "public", dates: [{ performanceId: "p1", entryFrom: null, entryUntil: null }] }],
      hasDescription: true,
      hasImage: true,
      hasSeason: true,
      hasPaymentMethod: true,
    };
    expect(checkPublish(input, at("2027-01-01T00:00:00Z")).warnings).toEqual([{ code: "performance_not_for_sale", performanceId: "p2" }]);
  });
});

describe("passes", () => {
  const at = (day: number, time = "12:00") => new Date(`2027-07-0${day}T${time}:00Z`);
  const date = (day: number, status: "scheduled" | "cancelled" = "scheduled") => ({ startsAt: at(day), endsAt: null, status });

  it("are sold online until their first or their last date starts; a cancelled date does not count", () => {
    const first = { passScan: "once", passSaleUntil: "first_date" } as const;
    const last = { passScan: "once", passSaleUntil: "last_date" } as const;
    const dates = [date(2), date(3), date(4)];
    expect(passOnSale(first, dates, at(2, "11:59"))).toBe(true);
    expect(passOnSale(first, dates, at(2))).toBe(false);
    expect(passOnSale(first, [date(2, "cancelled"), date(3)], at(2))).toBe(true);
    expect(passOnSale(last, dates, at(4, "11:59"))).toBe(true);
    expect(passOnSale(last, dates, at(4))).toBe(false);
    expect(passOnSale(first, [date(2, "cancelled")], at(1))).toBe(false);
    // Any other ticket type follows its date.
    expect(passOnSale({ passScan: null, passSaleUntil: "first_date" }, [], at(1))).toBe(true);
  });

  it("a date is over six hours after its start, or at its later end", () => {
    expect(isOver(date(2), at(2, "18:00"))).toBe(false);
    expect(isOver(date(2), at(2, "18:01"))).toBe(true);
    expect(isOver({ ...date(2), endsAt: at(3, "01:00") }, at(3, "00:30"))).toBe(false);
  });
});

describe("time slots", () => {
  const slots = (day: string, from: string, until: string, minutes: number, lastDay = day) =>
    timeSlots({ day, lastDay, from, until, minutes }, "Europe/Brussels")?.map((s) => [s.startsAt.toISOString(), s.endsAt.toISOString()]);

  it("follow each other until the end, the same every day; a rest is left out", () => {
    expect(slots("2027-07-01", "10:00", "11:45", 30, "2027-07-02")).toEqual([
      ["2027-07-01T08:00:00.000Z", "2027-07-01T08:30:00.000Z"],
      ["2027-07-01T08:30:00.000Z", "2027-07-01T09:00:00.000Z"],
      ["2027-07-01T09:00:00.000Z", "2027-07-01T09:30:00.000Z"],
      ["2027-07-02T08:00:00.000Z", "2027-07-02T08:30:00.000Z"],
      ["2027-07-02T08:30:00.000Z", "2027-07-02T09:00:00.000Z"],
      ["2027-07-02T09:00:00.000Z", "2027-07-02T09:30:00.000Z"],
    ]);
    expect(slots("2027-07-01", "23:00", "00:00", 60)).toEqual([["2027-07-01T21:00:00.000Z", "2027-07-01T22:00:00.000Z"]]);
  });

  it("stay whole when the clock changes", () => {
    // 02:00 does not exist on 28 March; on 31 October it comes twice.
    expect(slots("2027-03-28", "01:00", "04:00", 60)).toEqual([
      ["2027-03-28T00:00:00.000Z", "2027-03-28T01:00:00.000Z"],
      ["2027-03-28T01:00:00.000Z", "2027-03-28T02:00:00.000Z"],
    ]);
    const autumn = slots("2027-10-31", "01:00", "04:00", 60)!;
    expect(autumn).toHaveLength(3);
    for (const [i, slot] of autumn.slice(1).entries()) expect(slot[0]).toBe(autumn[i]![1]);
  });

  it("are refused when there are none or more than a hundred", () => {
    expect(slots("2027-07-01", "10:00", "10:20", 30)).toBeUndefined();
    expect(slots("2027-07-02", "10:00", "11:00", 30, "2027-07-01")).toBeUndefined();
    expect(slots("2027-07-01", "00:00", "00:00", 15)).toHaveLength(96);
    expect(slots("2027-07-01", "00:00", "00:00", 15, "2027-07-02")).toBeUndefined();
  });

  it("are sold until they end, any other date until it starts", () => {
    const date = { startsAt: new Date("2027-07-01T10:00:00Z"), endsAt: new Date("2027-07-01T11:00:00Z") };
    expect(saleEndOf({ ...date, timeSlot: true })).toEqual(date.endsAt);
    expect(saleEndOf({ ...date, timeSlot: false })).toEqual(date.startsAt);
  });
});

describe("cards and flex passes", () => {
  const type = { pricing: "fixed" as const, priceCents: 1000, minPerOrder: null, maxPerOrder: null, maxPerPerformance: null };
  const dates = ["a", "b", "c"].map((performanceId) => ({ performanceId, entryFrom: null, entryUntil: null }));

  it("have a number of visits or dates that makes sense, for one person", () => {
    const problem = (over: object) => ticketTypeProblem({ ...type, ...over });
    expect(problem({ passScan: "visits", visits: 10, dates })).toBeNull();
    for (const over of [
      { passScan: "visits" },
      { visits: 10 },
      { passScan: "visits", visits: 1 },
      { passScan: "visits", visits: 10, persons: 2 },
    ])
      expect(problem({ dates, ...over })).toMatch(/visits_invalid|persons_invalid/);
    expect(problem({ flexDates: 3, dates })).toBeNull();
    expect(problem({ flexDates: 3, dates: null })).toBeNull();
    for (const over of [{ flexDates: 4 }, { flexDates: 1 }, { flexDates: 2, passScan: "once" }, { flexDates: 2, persons: 2 }])
      expect(problem({ dates, ...over })).toMatch(/flex_dates_invalid|persons_invalid/);
  });
});

describe("ticketUsedUp", () => {
  const at = new Date("2026-07-02T10:00:00Z");
  const base = { passScan: null, visits: null, firstCheckedInAt: null, timesIn: 0, dates: null };
  const [fri, friLate, sat] = ["2026-07-02T10:00:00Z", "2026-07-02T18:00:00Z", "2026-07-03T10:00:00Z"].map((d) => ({
    startsAt: new Date(d),
  }));
  const used = (t: Partial<Parameters<typeof ticketUsedUp>[0]>) => ticketUsedUp({ ...base, ...t }, "Europe/Brussels");

  it("an ordinary ticket and a wristband: from the first time in", () => {
    expect(used({})).toBe(false);
    expect(used({ firstCheckedInAt: at, timesIn: 1 })).toBe(true);
    expect(used({ passScan: "once", dates: [fri!, sat!], firstCheckedInAt: at, timesIn: 1 })).toBe(true);
  });

  it("a card for visits: when all of them are used", () => {
    expect(used({ passScan: "visits", visits: 2, firstCheckedInAt: at, timesIn: 1 })).toBe(false);
    expect(used({ passScan: "visits", visits: 2, firstCheckedInAt: at, timesIn: 2 })).toBe(true);
  });

  it("a pass that goes in again: after its last date, or its last day", () => {
    const dates = [fri!, friLate!, sat!];
    expect(used({ passScan: "per_date", dates, firstCheckedInAt: at, timesIn: 2 })).toBe(false);
    expect(used({ passScan: "per_date", dates, firstCheckedInAt: at, timesIn: 3 })).toBe(true);
    expect(used({ passScan: "per_day", dates, firstCheckedInAt: at, timesIn: 1 })).toBe(false);
    expect(used({ passScan: "per_day", dates, firstCheckedInAt: at, timesIn: 2 })).toBe(true);
  });
});
