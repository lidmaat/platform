import type { Browser, Page } from "@playwright/test";
import { expect, expectNoViolations, test } from "./helpers";

// A buyer from start to finish (M2–M3, design doc 05 §3): the event page, two seats on the seating plan, the checkout, the
// confirmed order page and its PDF. With a free ticket type: the end-to-end server runs as production, where the test
// payment provider is refused (src/env.ts), so paying online is covered by the integration tests
// (src/modules/payments/payments.int.test.ts). Every page on the way is checked with axe (WCAG 2.2 AA).
// Builds on e2e/m1.spec.ts (the hall and its seating plan): its own event, so the box office in e2e/m5.spec.ts keeps
// the one ticket type it expects.

test.describe.configure({ mode: "serial" });

const VENUE = "Feestzaal";
const PLAN = "Theateropstelling";
const EVENT = "Sneeuwwitje";
const year = new Date().getFullYear() + 1;
const PERFORMANCE = `/e/sneeuwwitje/${year}-04-11-1500`;
const BUYER = { first: "Noor", last: "Şahin", email: "noor.claes@e2e.lidmaat.test" };

/** A visitor: no staff session, a fresh basket. */
async function visitor(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  return context.newPage();
}

test("an event with a free ticket type on the seating plan, published", async ({ page }) => {
  await page.goto("/dashboard/tickets/events");
  await page.getByRole("button", { name: "Nieuw evenement" }).click();
  await page.getByRole("dialog").getByLabel("Titel (Nederlands)").fill(EVENT);
  await page.getByRole("dialog").getByRole("button", { name: "Aanmaken" }).click();
  await expect(page.getByRole("heading", { name: EVENT })).toBeVisible();

  await page.getByRole("button", { name: "Voorstelling toevoegen" }).click();
  const perf = page.getByRole("dialog");
  await perf.getByLabel("Datum").fill(`${year}-04-11`);
  await perf.getByLabel("Aanvang").fill("15:00");
  await perf.getByLabel("Zaal", { exact: true }).selectOption({ label: VENUE });
  const planSelect = perf.getByLabel("Zaalplan");
  await planSelect.selectOption(await planSelect.locator("option", { hasText: PLAN }).getAttribute("value"));
  await perf.getByRole("button", { name: "Opslaan" }).click();
  await expect(page.getByRole("cell", { name: /\d+ stoelen/ })).toBeVisible();

  await page.getByRole("button", { name: "Tarief toevoegen" }).click();
  const tt = page.getByRole("dialog");
  await tt.locator("#tt-new-name-nl").fill("Vrijkaart");
  await tt.locator("#tt-new-pricing").selectOption("free");
  await tt.getByRole("button", { name: "Opslaan" }).click();
  await expect(page.getByRole("cell", { name: "Vrijkaart" })).toBeVisible();

  await page.getByRole("button", { name: "Publiceren" }).first().click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Publiceren" }).click();
  await expect(page.getByText("Gepubliceerd").first()).toBeVisible();
});

test("the checkout keeps what was filled in, and lets go of a basket for another event", async ({ page, browser, baseURL }) => {
  const post = async (path: string, data: object) => {
    const res = await page.request.post(`/api/v1${path}`, { headers: { origin: baseURL! }, data });
    expect(res.ok(), await res.text()).toBe(true);
    return (await res.json().catch(() => ({}))) as { id: string; slug: string };
  };
  // Another rate that asks a name, and an extra; and a second event.
  const { events } = (await (await page.request.get("/api/v1/events")).json()) as { events: { id: string; slug: string }[] };
  const { id } = events.find((e) => e.slug === "sneeuwwitje")!;
  await post(`/events/${id}/ticket-types`, { name: { nl: "Kind" }, pricing: "free", requiresAttendeeName: true });
  await post(`/events/${id}/extras`, { name: { nl: "Programmaboekje" }, priceCents: 0 });
  const other = await post("/events", { title: { nl: "Roodkapje" } });
  await post(`/events/${other.id}/ticket-types`, { name: { nl: "Vrijkaart" }, pricing: "free" });
  await post(`/events/${other.id}/performances`, { startsAt: `${year}-04-12T15:00:00+02:00`, capacity: 20 });
  await post(`/events/${other.id}/status`, { status: "published" });

  const buyer = await visitor(browser);
  await buyer.goto(PERFORMANCE);
  await buyer.getByRole("button", { name: /^Rij C, stoel 5,/ }).click();
  await expect(buyer.getByText(/Je plaatsen blijven nog/).first()).toBeVisible();
  await buyer.goto("/e/sneeuwwitje/checkout");
  await buyer.getByLabel("Voornaam").fill(BUYER.first);
  await buyer.getByLabel(/^Tarief voor/).selectOption({ label: "Kind — Gratis" });
  await buyer.getByLabel(/^Rij C, stoel 5/).fill("Lotte");
  await buyer.getByLabel("Programmaboekje").fill("2");
  await buyer.reload();
  await expect(buyer.getByLabel("Voornaam")).toHaveValue(BUYER.first);
  await expect(buyer.getByLabel(/^Tarief voor/).locator("option:checked")).toHaveText(/^Kind/);
  await expect(buyer.getByLabel(/^Rij C, stoel 5/)).toHaveValue("Lotte");
  await expect(buyer.getByLabel("Programmaboekje")).toHaveValue("2");
  await expect(buyer.getByRole("link", { name: "Terug naar de datum" })).toHaveAttribute("href", PERFORMANCE);

  await buyer.goto(`/e/${other.slug}/checkout`);
  await buyer.getByRole("button", { name: "Dat mandje leegmaken" }).click();
  await expect(buyer.getByRole("heading", { name: "Je winkelmandje is leeg" })).toBeVisible();
  await buyer.goto(PERFORMANCE);
  await expect(buyer.getByRole("button", { name: /^Rij C, stoel 5,(?!.*(gereserveerd|gekozen))/ })).toBeVisible();
  await buyer.context().close();
});

test("a buyer picks two seats, orders them and gets the tickets", async ({ browser }) => {
  const page = await visitor(browser);

  // The event page leads to the performance.
  await page.goto("/e/sneeuwwitje");
  await expect(page.getByRole("heading", { name: EVENT, level: 1 })).toBeVisible();
  await expectNoViolations(page);

  // Two seats on the plan: each click holds one, and a screen reader hears it.
  await page.goto(PERFORMANCE);
  await page.getByRole("button", { name: /^Rij B, stoel 5,/ }).click();
  await expect(page.getByRole("status").filter({ hasText: /toegevoegd/ })).toBeAttached();
  await page.getByRole("button", { name: /^Rij B, stoel 6,/ }).click();
  await expect(page.getByText(/Je plaatsen blijven nog/).first()).toBeVisible();
  await expectNoViolations(page);
  await page
    .getByRole("link", { name: "Naar afrekenen" })
    .or(page.getByRole("button", { name: "Naar afrekenen" }))
    .first()
    .click();

  // The checkout.
  await expect(page.getByRole("heading", { name: "Bestelling afronden" })).toBeVisible();
  await page.getByLabel("Voornaam").fill(BUYER.first);
  await page.getByLabel("Achternaam").fill(BUYER.last);
  await page.getByLabel("E-mailadres", { exact: true }).fill(BUYER.email);
  await page.getByLabel("E-mailadres nogmaals").fill(BUYER.email);
  const terms = page.getByRole("checkbox", { name: /akkoord/ });
  if (await terms.count()) await terms.check();
  await expectNoViolations(page);
  await page.getByRole("button", { name: /Verder naar betalen|Bestelling bevestigen/ }).click();

  // The order page: confirmed at once (nothing to pay), two tickets with their QR code, and the PDF.
  await expect(page.getByText("Je bestelling is bevestigd.")).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Bestelling / })).toBeVisible();
  await expect(page.getByRole("img", { name: /^QR-code van ticket \d van 2$/ })).toHaveCount(2);
  await expectNoViolations(page);

  const pdf = await page.request.get((await page.getByRole("link", { name: "Tickets downloaden (PDF)" }).getAttribute("href"))!);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  // The fonts every reader has cannot write this name: the built server found the ones to embed.
  expect((await pdf.body()).toString("latin1")).toContain("+IBMPlexSans-Bold");

  // Another visitor sees those seats as taken.
  const other = await visitor(browser);
  await other.goto(PERFORMANCE);
  await expect(other.getByRole("button", { name: /^Rij B, stoel 5,.*(bezet|verkocht)/i })).toBeVisible();
  await other.context().close();
  await page.context().close();
});

test("the order is in the dashboard, and the scanner page passes axe", async ({ page }) => {
  await page.goto("/dashboard/tickets/orders");
  await expect(
    page
      .getByRole("link", { name: new RegExp(BUYER.last) })
      .or(page.getByText(new RegExp(BUYER.last)))
      .first(),
  ).toBeVisible();
  await expectNoViolations(page);

  // The search belongs to the address: gone from the address by the sidebar, gone from the field; back again with "back".
  const search = page.getByRole("searchbox").first();
  await search.pressSequentially("niemand");
  await expect(page).toHaveURL(/q=niemand/);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("niemand");
  await page.getByRole("link", { name: "Bestellingen" }).first().click();
  await expect(page).toHaveURL(/orders$/);
  await expect(search).toHaveValue("");
  await page.goBack();
  await expect(search).toHaveValue("niemand");

  await page.goto("/dashboard/tickets/scan");
  await expect(page.getByText(/Pinokkio|Sneeuwwitje/).first()).toBeVisible();
  await expectNoViolations(page);
});
