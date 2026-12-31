import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type SeatStatus } from "@/core/events";
import nl from "@/i18n/messages/nl.json";
import { importGridLayout } from "@/modules/venues/import-grid";
import tsjb from "@/seating/fixtures/tsjb-grid.json";
import { listSeats } from "@/seating/layout";
import { SeatList } from "./seat-list";

const { layout } = importGridLayout(tsjb);
const seats = listSeats(layout);
const labels = new Map(seats.map((s) => [s.key, `Label ${s.key}`]));

const render = (props: { states?: Record<string, SeatStatus>; selected?: string[] } = {}) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="nl" messages={nl} timeZone="Europe/Brussels">
      <SeatList seats={seats} labels={labels} states={props.states} selected={new Set(props.selected)} onSeatClick={() => {}} />
    </NextIntlClientProvider>,
  );

describe("SeatList", () => {
  it("gives every free seat a button, under a heading per row or table", () => {
    const html = render();
    expect(html.match(/<button/g)).toHaveLength(116);
    expect(html).toContain('aria-label="Label J5"');
    const groups = new Set(seats.map((s) => `${s.sectionKey}/${s.groupKind}/${s.groupLabel}`));
    expect(html.match(/<h2/g)).toHaveLength(groups.size);
  });

  it("leaves out seats that are taken and counts the free ones", () => {
    const table = seats.filter((s) => s.groupLabel === seats.find((x) => x.key === "J5")!.groupLabel);
    const html = render({ states: { J5: "sold", J6: "held" } });
    expect(html).not.toContain('aria-label="Label J5"');
    expect(html).not.toContain('aria-label="Label J6"');
    expect(html).toContain(`${table.length - 2} vrij`);
  });

  it("says which seats are chosen", () => {
    expect(render({ selected: ["J5"] })).toMatch(/aria-label="Label J5" aria-pressed="true"/);
  });

  it("says so when nothing is free", () => {
    const html = render({ states: Object.fromEntries(seats.map((s) => [s.key, "sold" as const])) });
    expect(html).not.toContain("<button");
    expect(html).toContain("Er zijn geen vrije plaatsen.");
  });
});
