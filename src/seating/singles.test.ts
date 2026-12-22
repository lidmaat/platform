import { describe, expect, it } from "vitest";
import { addRowBlock } from "./edit";
import { emptyLayout, type Layout, listSeats, newPlanLayout } from "./layout";
import { singleSeatRule } from "./singles";

/** Rows of seats `a1`..: `rows` is the number of seats per row, `aisles` the seats (by key) with an aisle after them. */
function plan(rows: number[], aisles: string[] = [], zones: Record<string, string> = {}): Layout {
  const layout = emptyLayout();
  layout.sections = [
    {
      key: "s",
      label: {},
      groups: rows.map((n, r) => ({
        kind: "row" as const,
        key: `r${r}`,
        label: String.fromCharCode(65 + r),
        seats: Array.from({ length: n }, (_, i) => {
          const key = `${String.fromCharCode(97 + r)}${i + 1}`;
          return {
            key,
            label: String(i + 1),
            x: i * 50,
            y: r * 90,
            zone: zones[key] ?? "z",
            ...(aisles.includes(key) ? { aisleAfter: true } : {}),
          };
        }),
      })),
    },
  ] as Layout["sections"];
  return layout;
}

const freeExcept =
  (...taken: string[]) =>
  (key: string) =>
    !taken.includes(key);

describe("newSingles", () => {
  const rule = singleSeatRule(plan([6]));

  it("leaves a seat alone when you skip one next to someone", () => {
    expect(rule.newSingles(["a3"], freeExcept("a1", "a2"))).toEqual([]);
    expect(rule.newSingles(["a4"], freeExcept("a1", "a2"))).toEqual(["a3"]);
  });

  it("leaves the end seat of a row alone when you skip it", () => {
    expect(rule.newSingles(["a2"], freeExcept())).toEqual(["a1"]);
    expect(rule.newSingles(["a1"], freeExcept())).toEqual([]);
  });

  it("is fine when the seats you leave are two or more together", () => {
    expect(rule.newSingles(["a3"], freeExcept())).toEqual([]);
    expect(rule.newSingles(["a5", "a6"], freeExcept())).toEqual([]);
    expect(rule.newSingles(["a4", "a5"], freeExcept())).toEqual(["a6"]);
  });

  it("counts a whole choice at once: two seats close the gap", () => {
    expect(rule.newSingles(["a2"], freeExcept("a3", "a4", "a5", "a6"))).toEqual(["a1"]);
    expect(rule.newSingles(["a1", "a2"], freeExcept("a3", "a4", "a5", "a6"))).toEqual([]);
  });

  it("does not blame a choice for a seat that was alone already", () => {
    expect(rule.newSingles(["a3"], freeExcept("a2", "a4"))).toEqual([]);
    expect(rule.newSingles(["a5"], freeExcept("a2", "a4"))).toEqual(["a6"]);
  });

  it("treats an aisle like a wall", () => {
    const withAisle = singleSeatRule(plan([6], ["a2"]));
    // a1 a2 | a3 a4 a5 a6: taking a3 leaves nothing next to a4.. but a4 has a5.
    expect(withAisle.newSingles(["a2"], freeExcept())).toEqual(["a1"]);
    expect(withAisle.newSingles(["a3"], freeExcept())).toEqual([]);
    expect(withAisle.newSingles(["a4"], freeExcept())).toEqual(["a3"]);
  });

  it("leaves rows apart", () => {
    const two = singleSeatRule(plan([3, 3]));
    expect(two.newSingles(["a2"], freeExcept())).toEqual(["a1", "a3"]);
    expect(two.newSingles(["b2"], freeExcept("a2"))).toEqual(["b1", "b3"]);
  });

  it("does not apply to tables", () => {
    const layout = plan([3]);
    layout.sections[0]!.groups[0]!.kind = "table";
    expect(singleSeatRule(layout).newSingles(["a2"], freeExcept())).toEqual([]);
  });
});

describe("goodSeats and hasBetterChoice", () => {
  const rule = singleSeatRule(plan([5]));

  it("marks the seats that leave no seat alone", () => {
    expect([...rule.goodSeats(freeExcept("a1"))].sort()).toEqual(["a2", "a5"]);
    // a1 a2 a3 free: only the ends are good (the middle leaves two singles).
    expect([...singleSeatRule(plan([3])).goodSeats(freeExcept())].sort()).toEqual(["a1", "a3"]);
  });

  it("finds a better choice for a group only when the group fits without leaving one", () => {
    const free = freeExcept("a1");
    expect(rule.hasBetterChoice(2, null, free)).toBe(true);
    expect(rule.hasBetterChoice(4, null, free)).toBe(true);
    expect(rule.hasBetterChoice(5, null, free)).toBe(false);
  });

  it("suggests the nearest runs for a party, not single seats", () => {
    const row = singleSeatRule(plan([8]));
    // a1 and a2 are taken: a3-a6 and a5-a8 fit a party of 4; a4-a7 would leave a3 alone.
    const free = freeExcept("a1", "a2");
    expect(row.suggest(4, free, "a8", 1)).toEqual(["a5", "a6", "a7", "a8"]);
    expect(row.suggest(4, free, "a3").sort()).toEqual(["a3", "a4", "a5", "a6", "a7", "a8"]);
  });

  it("looks at the zones of the choice only", () => {
    const zoned = singleSeatRule(plan([4, 4], [], { a1: "x", a2: "x", a3: "x", a4: "x" }));
    expect(zoned.hasBetterChoice(1, new Set(["x"]), freeExcept())).toBe(true);
    expect(zoned.hasBetterChoice(1, new Set(["x"]), (k) => k.startsWith("b"))).toBe(false);
  });
});

/** Deterministic PRNG (mulberry32), so the layouts, choices and free/occupied assignments below are seeded. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A pseudo-random hall: blocks of rows, now and then with a middle aisle, like scripts/load/setup.ts builds. */
function randomHall(seed: number): Layout {
  const rng = mulberry32(seed);
  let layout = newPlanLayout();
  const blocks = 1 + Math.floor(rng() * 3);
  for (let b = 0; b < blocks; b++) {
    layout = addRowBlock(layout, {
      rows: 1 + Math.floor(rng() * 4),
      count: 3 + Math.floor(rng() * 12),
      curve: "straight",
      middleAisle: rng() < 0.5,
      numbering: "left-to-right",
    }).layout;
  }
  return layout;
}

describe("the rule never inspects seats farther than two from the choice (holds.ts:232-234)", () => {
  it("agrees with a free-status known only for keys ∪ near(keys) ∪ near(near(keys))", () => {
    for (let seed = 1; seed <= 8; seed++) {
      const layout = randomHall(seed * 1000);
      const rule = singleSeatRule(layout);
      const seats = listSeats(layout).filter((s) => s.groupKind === "row");
      const byKey = new Map(seats.map((s) => [s.key, s]));
      const rng = mulberry32(seed);
      for (let trial = 0; trial < 150; trial++) {
        // A random choice of 1..4 row seats, and a random free/occupied assignment.
        const shuffled = [...seats];
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = Math.floor(rng() * (i + 1));
          [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
        }
        const keys = shuffled.slice(0, 1 + Math.floor(rng() * 4)).map((s) => s.key);
        const free = new Set(seats.filter(() => rng() < 0.6).map((s) => s.key));
        const isFree = (key: string) => free.has(key);

        const full = rule.newSingles(keys, isFree);
        // holds.ts:232-234 reads only the seats up to two places from the choice; replicate that here.
        const near = rule.near(keys);
        const closeKeys = new Set([...keys, ...near, ...rule.near([...keys, ...near])]);
        const close = new Set([...closeKeys].filter(isFree));
        const partial = rule.newSingles(keys, (key) => close.has(key));
        expect(partial).toEqual(full);

        // Directly: every key the rule can inspect (around(keys) and their left/right) is within those two places.
        for (const key of near) {
          const s = byKey.get(key)!;
          for (const inspected of [s.key, s.leftKey, s.rightKey]) {
            if (inspected !== null) expect(closeKeys.has(inspected)).toBe(true);
          }
        }
      }
    }
  });
});
