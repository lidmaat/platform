import { describe, expect, it } from "vitest";
import { emptyLayout, type Layout } from "./layout";
import { issueTarget, layoutIssues, layoutWarnings, MIN_SEAT_DISTANCE } from "./rules";

type SeatSpec = { key: string; x: number; y: number; label?: string; zone?: string };

/** One row `r0` with the given seats. */
function row(seats: SeatSpec[], layout: Layout = emptyLayout()): Layout {
  layout.sections = [
    {
      key: "s",
      label: {},
      groups: [
        {
          kind: "row" as const,
          key: "r0",
          label: "A",
          seats: seats.map((s, i) => ({
            key: s.key,
            label: s.label ?? String(i + 1),
            x: s.x,
            y: s.y,
            ...(s.zone ? { zone: s.zone } : {}),
          })),
        },
      ],
    },
  ] as Layout["sections"];
  return layout;
}

const codes = (layout: Layout) => layoutIssues(layout).map((i) => i.code);

describe("layoutIssues", () => {
  it("calls a plan without seats not ready", () => {
    expect(codes(emptyLayout())).toEqual(["no_seats"]);
  });

  it("accepts a plan with well-spaced seats", () => {
    expect(
      layoutIssues(
        row([
          { key: "a", x: 100, y: 100 },
          { key: "b", x: 200, y: 100 },
        ]),
      ),
    ).toEqual([]);
  });

  it("finds duplicate keys and labels", () => {
    const issues = layoutIssues(
      row([
        { key: "a", x: 100, y: 100, label: "1" },
        { key: "a", x: 200, y: 100, label: "1" },
      ]),
    );
    expect(issues.map((i) => i.code).sort()).toEqual(["duplicate_key", "duplicate_seat_label"]);
  });

  it("finds a seat in an unknown zone and one outside the plan", () => {
    const issues = layoutIssues(
      row([
        { key: "a", x: 100, y: 100, zone: "nope" },
        { key: "b", x: 5000, y: 100 },
      ]),
    );
    expect(issues.map((i) => i.code).sort()).toEqual(["outside_plan", "unknown_zone"]);
  });

  it("finds seats that lie on top of each other", () => {
    const close = MIN_SEAT_DISTANCE - 1;
    const issues = layoutIssues(
      row([
        { key: "a", x: 100, y: 100 },
        { key: "b", x: 100 + close, y: 100 },
      ]),
    );
    expect(issues).toEqual([{ code: "overlapping_seats", path: "sections.0.groups.0.seats.1" }]);
  });
});

describe("issueTarget", () => {
  it("points at the row and the seat of an issue", () => {
    const layout = row([
      { key: "a", x: 100, y: 100 },
      { key: "b", x: 200, y: 100 },
    ]);
    expect(issueTarget(layout, { code: "unknown_zone", path: "sections.0.groups.0.seats.1" })).toEqual({ item: "r0", seat: "b" });
    expect(issueTarget(layout, { code: "duplicate_group_label", path: "sections.0.groups.0" })).toEqual({ item: "r0" });
  });

  it("points at nothing for plan-wide issues", () => {
    expect(issueTarget(emptyLayout(), { code: "no_seats", path: "" })).toEqual({});
  });
});

describe("layoutWarnings", () => {
  it("is quiet for a normal row", () => {
    expect(
      layoutWarnings(
        row([
          { key: "a", x: 100, y: 100 },
          { key: "b", x: 160, y: 100 },
        ]),
      ),
    ).toEqual([]);
  });

  it("warns about seats narrower than the guideline", () => {
    const warnings = layoutWarnings(
      row([
        { key: "a", x: 100, y: 100 },
        { key: "b", x: 135, y: 100 },
      ]),
    );
    expect(warnings.map((w) => w.code)).toEqual(["narrow_seats"]);
  });

  it("warns about a row longer than 16 seats without an aisle", () => {
    const seats = Array.from({ length: 17 }, (_, i) => ({ key: `s${i}`, x: 100 + i * 60, y: 100 }));
    expect(layoutWarnings(row(seats)).map((w) => w.code)).toEqual(["long_row"]);
  });
});
