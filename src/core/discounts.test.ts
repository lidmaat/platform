import { describe, expect, it } from "vitest";
import { chooseDiscounts, discountProblem, type DiscountRule, type DiscountTicket, normalizeCode } from "./discounts";

const now = new Date("2027-01-10T12:00:00Z");

const rule = (values: Partial<DiscountRule> = {}): DiscountRule => ({
  id: "d",
  kind: "percentage",
  value: 10,
  combinable: false,
  allTickets: true,
  targetIds: [],
  minTickets: null,
  minDates: null,
  maxTicketsPerOrder: null,
  maxUses: null,
  validFrom: null,
  validUntil: null,
  ...values,
});
const tickets = (quantity: number, unitCents = 1000, values: Partial<DiscountTicket> = {}): DiscountTicket => ({
  targetIds: ["event", "adult"],
  performanceIds: ["fri"],
  unitCents,
  quantity,
  ...values,
});

describe("discountProblem", () => {
  it("needs enough tickets that match", () => {
    expect(discountProblem(rule({ minTickets: 10 }), [tickets(4), tickets(5)], 0, now)).toBe("min_tickets:10");
    expect(discountProblem(rule({ minTickets: 10 }), [tickets(4), tickets(6)], 0, now)).toBeNull();
    const kids = rule({ minTickets: 2, allTickets: false, targetIds: ["child"] });
    expect(discountProblem(kids, [tickets(5), tickets(1, 500, { targetIds: ["event", "child"] })], 0, now)).toBe("min_tickets:2");
  });

  it("counts different dates, all those of a pass", () => {
    const three = rule({ minDates: 3 });
    const on = (...performanceIds: string[]) => tickets(1, 1000, { performanceIds });
    expect(discountProblem(three, [on("fri"), on("fri"), on("sat")], 0, now)).toBe("min_dates:3");
    expect(discountProblem(three, [on("fri"), on("sat"), on("sun")], 0, now)).toBeNull();
    expect(discountProblem(three, [on("fri", "sat", "sun")], 0, now)).toBeNull();
  });

  it("is only for its own events, subscriptions or ticket types", () => {
    expect(discountProblem(rule({ allTickets: false, targetIds: ["event"] }), [tickets(1)], 0, now)).toBeNull();
    expect(discountProblem(rule({ allTickets: false, targetIds: ["adult"] }), [tickets(1)], 0, now)).toBeNull();
    expect(discountProblem(rule({ allTickets: false, targetIds: ["other"] }), [tickets(1)], 0, now)).toBe("other_tickets");
    // What it was for was deleted: it does not become a discount on everything.
    expect(discountProblem(rule({ allTickets: false }), [tickets(1)], 0, now)).toBe("other_tickets");
  });

  it("runs from its first moment until its last, and until it is used up", () => {
    expect(discountProblem(rule({ validFrom: new Date(+now + 1) }), [tickets(1)], 0, now)).toBe("not_yet");
    expect(discountProblem(rule({ validFrom: now }), [tickets(1)], 0, now)).toBeNull();
    expect(discountProblem(rule({ validUntil: now }), [tickets(1)], 0, now)).toBe("over");
    expect(discountProblem(rule({ maxUses: 5 }), [tickets(1)], 4, now)).toBeNull();
    expect(discountProblem(rule({ maxUses: 5 }), [tickets(1)], 5, now)).toBe("used_up");
  });
});

describe("chooseDiscounts", () => {
  it("rounds a percentage per ticket, to the cent", () => {
    expect(chooseDiscounts([rule({ value: 10 })], [tickets(3, 1255), tickets(1, 333)])).toEqual({
      applied: [{ id: "d", amountCents: 3 * 126 + 33 }],
      perItem: [378, 33],
    });
  });

  it("takes an amount off every ticket, never more than it costs", () => {
    const result = chooseDiscounts([rule({ kind: "amount", value: 300 })], [tickets(2, 1000), tickets(1, 200), tickets(1, 0)]);
    expect(result).toEqual({ applied: [{ id: "d", amountCents: 800 }], perItem: [600, 200, 0] });
  });

  it("leaves tickets alone it is not for", () => {
    const kids = rule({ value: 50, allTickets: false, targetIds: ["child"] });
    expect(chooseDiscounts([kids], [tickets(2), tickets(1, 500, { targetIds: ["event", "child"] })]).perItem).toEqual([0, 250]);
  });

  it("gives at most so many tickets of an order the discount, the dearest first", () => {
    const two = rule({ value: 50, maxTicketsPerOrder: 2 });
    expect(chooseDiscounts([two], [tickets(3, 500), tickets(1, 2000)]).perItem).toEqual([250, 1000]);
  });

  it("without combining: the one that saves most", () => {
    const ten = rule({ id: "ten", value: 10 });
    const three = rule({ id: "three", kind: "amount", value: 300 });
    expect(chooseDiscounts([ten, three], [tickets(2)])).toEqual({ applied: [{ id: "three", amountCents: 600 }], perItem: [600] });
  });

  it("adds up the ones that combine, or takes a single one that saves more", () => {
    const a = rule({ id: "a", value: 10, combinable: true });
    const b = rule({ id: "b", kind: "amount", value: 100, combinable: true });
    expect(chooseDiscounts([a, b, rule({ id: "c", value: 15 })], [tickets(1)])).toEqual({
      applied: [
        { id: "a", amountCents: 100 },
        { id: "b", amountCents: 100 },
      ],
      perItem: [200],
    });
    expect(chooseDiscounts([a, b, rule({ id: "c", value: 25 })], [tickets(1)]).applied).toEqual([{ id: "c", amountCents: 250 }]);
  });

  it("never goes below nothing, also together", () => {
    const all = rule({ id: "all", value: 100, combinable: true });
    const more = rule({ id: "more", kind: "amount", value: 100, combinable: true });
    expect(chooseDiscounts([all, more], [tickets(2)])).toEqual({ applied: [{ id: "all", amountCents: 2000 }], perItem: [2000] });
    // Per ticket: what is too much on one does not come off the others beside it.
    const one = (id: string) => rule({ id, value: 60, combinable: true, maxTicketsPerOrder: 1 });
    expect(chooseDiscounts([one("a"), one("b")], [tickets(3)]).perItem).toEqual([1000]);
  });

  it("gives nothing without a discount, or on free tickets", () => {
    expect(chooseDiscounts([], [tickets(2)])).toEqual({ applied: [], perItem: [0] });
    expect(chooseDiscounts([rule()], [tickets(2, 0)])).toEqual({ applied: [], perItem: [0] });
  });
});

it("reads a code whatever its case and spaces", () => {
  expect(normalizeCode(" leden-2027 ")).toBe("LEDEN-2027");
});
