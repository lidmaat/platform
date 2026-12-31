import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDraft, readDraft, restoreExtras, restoreNames, restoreRates, saveDraft } from "./checkout-draft";

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
});
afterEach(() => void vi.unstubAllGlobals());

describe("the draft of a checkout", () => {
  it("keeps what was saved part by part, until it is cleared", () => {
    saveDraft("/e/peter-pan", { buyer: { firstName: "Noor" }, names: [["name-a", "An"]] });
    saveDraft("/e/peter-pan", { extras: { drink: 2 } });
    expect(readDraft("/e/peter-pan")).toEqual({ buyer: { firstName: "Noor" }, names: [["name-a", "An"]], rates: {}, extras: { drink: 2 } });
    clearDraft();
    expect(readDraft("/e/peter-pan")).toEqual({ buyer: {}, names: [], rates: {}, extras: {} });
  });

  it("takes only the buyer's own details along to another event", () => {
    saveDraft("/e/peter-pan", { buyer: { firstName: "Noor" }, names: [["name-a", "An"]], rates: { a: "child" }, extras: { drink: 2 } });
    expect(readDraft("/e/pinokkio")).toEqual({ buyer: { firstName: "Noor" }, names: [], rates: {}, extras: {} });
    saveDraft("/e/pinokkio", { extras: { program: 1 } });
    expect(readDraft("/e/pinokkio")).toEqual({ buyer: { firstName: "Noor" }, names: [], rates: {}, extras: { program: 1 } });
  });

  it("forgets, but works, without storage or with something else in it", () => {
    sessionStorage.setItem("lidmaat.checkout", "null");
    expect(readDraft("/e/peter-pan").names).toEqual([]);
    vi.stubGlobal("sessionStorage", undefined);
    saveDraft("/e/peter-pan", { extras: { drink: 2 } });
    expect(readDraft("/e/peter-pan").extras).toEqual({});
  });
});

describe("restoreNames", () => {
  it("gives every field its own name back", () => {
    expect(
      restoreNames(
        ["b", "a"],
        [
          ["a", "An"],
          ["b", "Bo"],
        ],
      ),
    ).toEqual({ a: "An", b: "Bo" });
  });
  it("gives the names of seats that were lost to the seats chosen instead", () => {
    expect(
      restoreNames(
        ["c", "a", "d", "e"],
        [
          ["a", "An"],
          ["b", "Bo"],
          ["x", ""],
        ],
      ),
    ).toEqual({ a: "An", c: "Bo" });
  });
});

describe("restoreRates", () => {
  const saved = { a: "child", b: "adult" };
  it("gives the rates back when the seats are the same", () => {
    expect(restoreRates(["b", "a"], saved, () => true)).toEqual(saved);
  });
  it("starts over with other seats, or when a rate does not sell there any more", () => {
    expect(restoreRates(["a"], saved, () => true)).toEqual({});
    expect(restoreRates(["a", "c"], saved, () => true)).toEqual({});
    expect(restoreRates(["a", "b"], saved, (_, rate) => rate !== "child")).toEqual({});
    expect(restoreRates([], {}, () => true)).toEqual({});
  });
});

describe("restoreExtras", () => {
  it("keeps what is still for sale, up to what is left", () => {
    const extras = [
      { id: "drink", left: 1 },
      { id: "program", left: null },
      { id: "gone", left: 0 },
    ];
    expect(restoreExtras(extras, { drink: 3, program: 2, gone: 1, other: 4 })).toEqual({ drink: 1, program: 2 });
  });
});
