import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import nl from "@/i18n/messages/nl.json";
import tsjb from "@/seating/fixtures/tsjb-grid.json";
import { importGridLayout } from "@/modules/venues/import-grid";
import { type SeatStatus } from "@/core/events";
import { SeatMap } from "./seat-map";

const { layout } = importGridLayout(tsjb);

function render(
  props: {
    states?: Record<string, SeatStatus>;
    interactive?: boolean;
    forBuyer?: boolean;
    selected?: string[];
    refused?: string[];
    seatPrices?: Record<string, string>;
  } = {},
) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="nl" messages={nl} timeZone="Europe/Brussels">
      <SeatMap
        layout={layout}
        locale="nl"
        fallback="nl"
        title="Zaalplan 1"
        states={props.states}
        forBuyer={props.forBuyer}
        selected={props.selected && new Set(props.selected)}
        refused={props.refused && new Set(props.refused)}
        seatPrices={props.seatPrices}
        onSeatClick={props.interactive ? () => {} : undefined}
      />
    </NextIntlClientProvider>,
  );
}

describe("SeatMap", () => {
  it("draws every seat with a spoken label (a table seat by its own code), and one tab stop", () => {
    const html = render();
    expect(html.match(/role="img"/g)).toHaveLength(116);
    expect(html).toContain('aria-label="Plaats J5, zone Standaard"');
    // One seat in the tab order; the arrow keys reach the others.
    expect(html.match(/<g role="img"[^>]*tabindex="0"/g)).toHaveLength(1);
    // It starts top left on the plan.
    expect(html).toMatch(/<g role="img" aria-label="Plaats J5[^"]*" tabindex="0"/);
    expect(html).toContain('aria-label="Zaalplan 1"');
    expect(html).toContain(">Podium<");
  });

  it("makes seats buttons when they can be chosen, and tells their state", () => {
    const html = render({ interactive: true, states: { J5: "sold" } });
    expect(html.match(/<g role="button"/g)).toHaveLength(116);
    expect(html).toContain('aria-label="Plaats J5, zone Standaard, verkocht"');
    expect(html).toMatch(/aria-label="Plaats J5[^"]*"[^>]*aria-disabled="true"/);
  });

  it("says a chosen seat once: by aria-pressed, not also in its label", () => {
    const html = render({ interactive: true, selected: ["J5"] });
    expect(html).toMatch(/aria-label="Plaats J5, zone Standaard" aria-pressed="true"/);
    expect(html).not.toContain("gekozen");
  });

  it("marks sold and blocked seats by shape, not only by grey", () => {
    const html = render({ states: { J5: "sold", J6: "blocked" } });
    const seat = (label: string) => html.match(new RegExp(`aria-label="Plaats ${label}[^"]*"[^>]*>(.*?)</g>`))![1];
    expect(seat("J5")!.match(/<path/g)).toHaveLength(1);
    expect(seat("J5")).not.toContain(">J5<");
    expect(seat("J6")).toMatch(/<path d="M[^"]*M/);
    expect(seat("J7")).toContain(">J7<");
  });

  it("draws a refused seat with a red ring and says it is no good choice", () => {
    const html = render({ interactive: true, refused: ["J5"] });
    expect(html).toContain('aria-label="Plaats J5, zone Standaard, geen goede keuze"');
    const seat = html.match(/aria-label="Plaats J5[^"]*"[^>]*>(.*?)<\/g>/)![1];
    expect(seat).toMatch(/<circle[^>]*class="stroke-destructive"/);
  });

  it("says what a seat costs in its spoken label when the page gives prices", () => {
    const html = render({ seatPrices: { standaard: "€ 25,00" } });
    expect(html).toContain('aria-label="Plaats J5, zone Standaard, prijs € 25,00"');
  });

  it("tells a buyer a blocked seat is not available, and offers the seats as a list", () => {
    const html = render({ interactive: true, forBuyer: true, states: { J5: "blocked" } });
    expect(html).toContain('aria-label="Plaats J5, zone Standaard, niet beschikbaar"');
    expect(html).not.toContain("geblokkeerd");
    expect(html).toContain("Kies uit een lijst");
    expect(render({ interactive: true, states: {} })).not.toContain("Kies uit een lijst");
  });
});
