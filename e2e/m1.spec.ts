import type { Page } from "@playwright/test";
import { expect, test } from "./helpers";
import { E2E_PORT } from "../playwright.config";

// Milestone 1 from start to finish, as an organization would do it: a hall with a seating
// plan from the template, an event with a performance on that plan, a ticket type with
// another price in a zone, publishing, and blocking seats for the performance. Then that
// the seating editor saves when leaving it, that form errors are told at their field, and
// that the admin pages tell a visitor without a session nothing. Each step builds on the
// one before (one database, one worker).

test.describe.configure({ mode: "serial" });

// Names that appear nowhere in the UI texts: the last test looks for them in a response.
const VENUE = "Feestzaal";
const PLAN = "Theateropstelling";
const EVENT = "Pinokkio";
const year = new Date().getFullYear() + 1;

async function openVenue(page: Page) {
  await page.goto("/dashboard/tickets/venues");
  await page.getByRole("link", { name: VENUE }).click();
}

test("a hall with a seating plan from the template", async ({ page }) => {
  await page.goto("/dashboard/tickets/venues");
  await page.getByRole("button", { name: "Zaal toevoegen" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Naam").fill(VENUE);
  await dialog.getByLabel("Standaardcapaciteit").fill("150");
  await dialog.getByRole("button", { name: "Opslaan" }).click();
  await expect(page.getByRole("link", { name: VENUE })).toBeVisible();

  await openVenue(page);
  await page.getByRole("button", { name: "Leeg zaalplan" }).click();
  await page.getByRole("dialog").getByLabel("Naam").fill(PLAN);
  await page.getByRole("dialog").getByRole("button", { name: "Opslaan" }).click();
  await expect(page.getByRole("heading", { name: PLAN })).toBeVisible();

  // The editor: a new plan has a stage and offers a template.
  await page.getByRole("link", { name: "Bewerken" }).click();
  await page.getByRole("button", { name: "Begin met een sjabloon" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Sjabloon gebruiken" }).click();
  // Saved by itself shortly after.
  await expect(page.getByRole("status").filter({ hasText: /opgeslagen om/ })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("klaar voor gebruik").first()).toBeVisible();
});

test("an event on that plan, with a price per zone, published", async ({ page }) => {
  await page.goto("/dashboard/tickets/events");
  await page.getByRole("button", { name: "Nieuw evenement" }).click();
  await page.getByRole("dialog").getByLabel("Titel (Nederlands)").fill(EVENT);
  await page.getByRole("dialog").getByRole("button", { name: "Aanmaken" }).click();
  await expect(page.getByRole("heading", { name: EVENT })).toBeVisible();

  // A performance on the seating plan: its preview shows, and there is no capacity field.
  await page.getByRole("button", { name: "Voorstelling toevoegen" }).click();
  const perf = page.getByRole("dialog");
  await perf.getByLabel("Datum").fill(`${year}-03-14`);
  await perf.getByLabel("Aanvang").fill("20:00");
  await perf.getByLabel("Zaal", { exact: true }).selectOption({ label: VENUE });
  const planSelect = perf.getByLabel("Zaalplan");
  await planSelect.selectOption(await planSelect.locator("option", { hasText: PLAN }).getAttribute("value"));
  await expect(perf.getByText(/Standaard\s*\(\d+\)/)).toBeVisible();
  // No free places next to a seating plan (not sold there): the field is gone.
  await expect(perf.getByLabel("Capaciteit")).toHaveCount(0);
  await perf.getByRole("button", { name: "Opslaan" }).click();
  await expect(page.getByRole("cell", { name: /\d+ stoelen/ })).toBeVisible();

  // A ticket type, cheaper in the zone of the plan.
  await page.getByRole("button", { name: "Tarief toevoegen" }).click();
  const tt = page.getByRole("dialog");
  await tt.locator("#tt-new-name-nl").fill("Volwassene");
  await tt.locator("#tt-new-price").fill("15,00");
  // Only name and price are in view; the rest is folded away.
  await expect(tt.locator("#tt-new-visibility")).toBeHidden();
  await tt.getByText("Andere prijs per zone").click();
  await tt.locator("#tt-new-zone-mode-standaard").selectOption("other");
  await tt.getByLabel("Prijs in zone Standaard").fill("12,50");
  // Box office only: the end-to-end server runs as production without a payment method, and publishing
  // a priced ticket type that buyers can order online is refused then (no_payment_method).
  await tt.getByText("Kassa en deur").click();
  await tt.locator("#tt-new-visibility").selectOption("box_office_only");
  // A mistake in a group that was closed again opens it.
  await tt.getByText("Limieten").click();
  await tt.locator("#tt-new-minPerOrder").fill("0");
  await tt.getByText("Limieten").click();
  await expect(tt.locator("#tt-new-minPerOrder")).toBeHidden();
  await tt.getByRole("button", { name: "Opslaan" }).click();
  await expect(tt.locator("#tt-new-minPerOrder")).toBeFocused();
  await tt.locator("#tt-new-minPerOrder").fill("");
  await tt.getByRole("button", { name: "Opslaan" }).click();
  await expect(page.getByRole("cell", { name: /Standaard € 12,50/ })).toBeVisible();
  // Groups with a value are open when it is changed later.
  await page.getByRole("button", { name: /^Bewerken.*Volwassene/ }).click();
  await expect(tt.getByLabel("Prijs in zone Standaard")).toBeVisible();
  await expect(tt.getByLabel("Wie kan het kiezen?")).toBeVisible();
  await expect(tt.getByLabel("Min. per bestelling")).toBeHidden();
  await page.keyboard.press("Escape");

  // Publishing freezes the plan.
  await page.getByRole("button", { name: "Publiceren" }).first().click();
  await expect(page.getByRole("alertdialog").or(page.getByRole("dialog"))).toContainText("Klaar om te publiceren?");
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Publiceren" }).click();
  await expect(page.getByText("Gepubliceerd").first()).toBeVisible();
  // Screen readers hear it too, not only the badge changing.
  await expect(page.getByRole("status").filter({ hasText: "Status gewijzigd: Gepubliceerd." })).toBeAttached();
});

test("seats blocked for the performance, and released again", async ({ page }) => {
  await page.goto("/dashboard/tickets/events");
  await page.getByRole("link", { name: EVENT, exact: true }).click();
  await page.getByRole("navigation", { name: "Onderdelen" }).getByRole("link", { name: "Instellingen" }).click();
  await page.getByRole("link", { name: /^Plaatsen:/ }).click();
  await expect(page.getByRole("link", { name: "Plaatsen blokkeren" })).toHaveAttribute("aria-current", "page");

  await page.getByRole("button", { name: /^Rij A, stoel 1,/ }).click();
  await page.getByRole("button", { name: /^Rij A, stoel 2,/ }).click();
  // The count shows twice: in the panel, and in a live region that reads it to screen readers.
  await expect(page.getByRole("status").filter({ hasText: "2 plaatsen gekozen" })).toBeAttached();
  await page.getByLabel("Reden (optioneel)").fill("camera");
  await page.getByRole("button", { name: "Blokkeren", exact: true }).click();
  await expect(page.getByText("2 plaatsen geblokkeerd.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Rij A, stoel 1,.*geblokkeerd/ })).toBeVisible();

  await page.getByRole("button", { name: "Kies deze (2)" }).click();
  await page.getByRole("button", { name: "Vrijgeven" }).click();
  await expect(page.getByText("2 plaatsen vrijgegeven.")).toBeVisible();
});

test("the list opens on the current season, its rows are links, and the web address is checked while typing", async ({ page, baseURL }) => {
  const headers = { origin: baseURL! };
  const season = await page.request.post("/api/v1/seasons", {
    headers,
    data: { name: { nl: "Nu" }, startsOn: `${new Date().getFullYear()}-01-01`, endsOn: `${new Date().getFullYear()}-12-31` },
  });
  expect(season.status()).toBe(201);
  const { id } = (await season.json()) as { id: string };

  // The event has no season.
  await page.goto("/dashboard/tickets/events");
  await expect(page.getByLabel("Seizoen")).toHaveValue(id);
  await expect(page.getByText("Geen evenementen in deze selectie.")).toBeVisible();
  await page.getByLabel("Seizoen").selectOption("all");
  await expect(page).toHaveURL(/season=all/);
  const row = page.getByRole("row").filter({ hasText: EVENT });
  await expect(row.getByRole("link", { name: "Pagina voor kopers" })).toHaveAttribute("href", "/e/pinokkio");
  const popup = page.waitForEvent("popup");
  await row.getByRole("link", { name: "Pagina voor kopers" }).click();
  await expect((await popup).getByRole("heading", { name: EVENT, level: 1 })).toBeVisible();
  // Anywhere else in the row opens the event.
  await row.click();
  await expect(page).toHaveURL(/\/events\/pinokkio$/);
  await expect(page.getByRole("link", { name: "Pagina voor kopers" })).toHaveAttribute("href", "/e/pinokkio");

  const other = await page.request.post("/api/v1/events", { headers, data: { title: { nl: "Bezet" } } });
  const { id: otherId } = (await other.json()) as { id: string };
  await page.getByRole("navigation", { name: "Onderdelen" }).getByRole("link", { name: "Instellingen" }).click();
  const slug = page.getByLabel("Webadres");
  await slug.fill("bezet");
  await expect(page.getByText(/^Dit webadres is al in gebruik/)).toBeVisible();
  await expect(slug).toHaveAttribute("aria-invalid", "true");
  await slug.fill("vrij-adres");
  await expect(page.getByText("Dit webadres is beschikbaar.")).toBeVisible();
  await slug.fill("Niet goed");
  await expect(page.getByText(/^Gebruik enkel kleine letters/)).toBeVisible();

  expect((await page.request.delete(`/api/v1/events/${otherId}`, { headers })).status()).toBe(204);
  expect((await page.request.delete(`/api/v1/seasons/${id}`, { headers })).status()).toBe(204);
});

test("taking the event off sale asks first", async ({ page }) => {
  await page.goto("/dashboard/tickets/events");
  await page.getByRole("link", { name: EVENT, exact: true }).click();
  await page.getByRole("navigation", { name: "Onderdelen" }).getByRole("link", { name: "Instellingen" }).click();
  await page.getByRole("button", { name: "Terug naar concept" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Terug naar concept?");
  await dialog.getByRole("button", { name: "Annuleren" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Gepubliceerd").first()).toBeVisible();
});

// A 1×1 PNG: enough for an upload.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("the description editor: one tab stop for the toolbar, and a new photo asks for its description", async ({ page }) => {
  await page.goto("/dashboard/tickets/events");
  await page.getByRole("link", { name: EVENT, exact: true }).click();
  await page.getByRole("navigation", { name: "Onderdelen" }).getByRole("link", { name: "Instellingen" }).click();
  const toolbar = page.getByRole("toolbar", { name: "Opmaak" }).first();
  const text = page.getByRole("textbox", { name: /^Beschrijving \(/ }).first();

  // Into the toolbar, along it with the arrow keys, and one Tab further is the text.
  await toolbar.getByRole("button", { name: "Kop", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(toolbar.getByRole("button", { name: "Tussenkop" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(toolbar.getByRole("button", { name: "Foto toevoegen" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(text).toBeFocused();
  await page.keyboard.type("Een sprookje");
  // Back again: the stop is the button that had the focus last.
  await page.keyboard.press("Shift+Tab");
  await expect(toolbar.getByRole("button", { name: "Foto toevoegen" })).toBeFocused();

  // Escape in the link field goes back to the text.
  await page.keyboard.press("Home");
  await toolbar.getByRole("button", { name: "Link toevoegen" }).click();
  await expect(page.getByLabel("Webadres van de link")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Webadres van de link")).toHaveCount(0);
  await expect(text).toBeFocused();

  // A new photo: its description field gets the focus; Enter goes back to the text.
  const chooser = page.waitForEvent("filechooser");
  await toolbar.getByRole("button", { name: "Foto toevoegen" }).click();
  await (await chooser).setFiles({ name: "cast.png", mimeType: "image/png", buffer: PNG });
  const alt = page.getByLabel("Wat staat er op de foto?");
  await expect(alt).toBeFocused();
  await page.getByRole("button", { name: "Beschrijving opslaan" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 foto heeft nog geen beschrijving" })).toBeVisible();

  await text.locator("img").click();
  await alt.fill("De cast op het podium");
  await page.keyboard.press("Enter");
  await expect(text).toBeFocused();
  await page.getByRole("button", { name: "Beschrijving opslaan" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Beschrijving opgeslagen." })).not.toContainText("geen beschrijving");
});

test("a change in the seating editor is saved when leaving through the sidebar", async ({ page }) => {
  await openVenue(page);
  await page.getByRole("link", { name: PLAN }).click();
  await page.getByRole("link", { name: "Bewerken" }).click();
  await page.getByRole("button", { name: "Planinstellingen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Zone toevoegen" }).click();
  await page.keyboard.press("Escape");
  // Well within the autosave delay.
  await page.getByRole("link", { name: "Zalen" }).click();
  await expect(page.getByRole("heading", { name: "Zalen" })).toBeVisible();

  await page.getByRole("link", { name: VENUE }).click();
  await page.getByRole("link", { name: PLAN }).click();
  await page.getByRole("link", { name: "Bewerken" }).click();
  await page.getByRole("button", { name: "Planinstellingen" }).click();
  await expect(page.getByRole("dialog").getByLabel("Naam van de zone")).toHaveCount(2);
  await page.keyboard.press("Escape");
});

test("a form error is told at its field", async ({ page }) => {
  // From the API: the name is taken.
  await page.goto("/dashboard/tickets/venues");
  await page.getByRole("button", { name: "Zaal toevoegen" }).click();
  const venue = page.getByRole("dialog");
  await venue.getByLabel("Naam").fill(VENUE);
  await venue.getByRole("button", { name: "Opslaan" }).click();
  await expect(venue.getByLabel("Naam")).toHaveAttribute("aria-invalid", "true");
  await expect(venue.getByLabel("Naam")).toHaveAccessibleDescription("Er bestaat al een zaal met deze naam.");
  await page.keyboard.press("Escape");

  // Checked before sending: doors after the start.
  await page.goto("/dashboard/tickets/events");
  await page.getByRole("link", { name: EVENT, exact: true }).click();
  await page.getByRole("navigation", { name: "Onderdelen" }).getByRole("link", { name: "Instellingen" }).click();
  await page.getByRole("button", { name: "Voorstelling toevoegen" }).click();
  const perf = page.getByRole("dialog");
  await perf.getByLabel("Datum").fill(`${year}-03-15`);
  await perf.getByLabel("Aanvang").fill("20:00");
  await perf.getByLabel("Deuren open").fill("21:00");
  await perf.getByRole("button", { name: "Opslaan" }).click();
  await expect(perf.getByLabel("Deuren open")).toHaveAttribute("aria-invalid", "true");
  await expect(perf.getByLabel("Deuren open")).toHaveAccessibleDescription(/De deuren gaan open na de aanvang/);
});

test("the default language is always offered; the others are saved as chosen", async ({ page }) => {
  await page.goto("/dashboard/settings");
  // By id and value: the page changes language together with the default.
  const defaultLocale = page.locator("#defaultLocale");
  const dutch = page.locator('input[type="checkbox"][value="nl"]');
  const english = page.locator('input[type="checkbox"][value="en"]');
  const form = page.locator("form").filter({ has: defaultLocale });
  const save = form.getByRole("button", { name: /Opslaan|Save/ });
  await expect(dutch).toBeDisabled();
  await expect(dutch).toBeChecked();

  // Another default: its box turns on and locks, the old default becomes a free choice.
  await defaultLocale.selectOption("en");
  await expect(english).toBeDisabled();
  await expect(english).toBeChecked();
  await expect(dutch).toBeEnabled();
  await dutch.uncheck();
  await save.click();
  await expect(form.getByText(/Opgeslagen|Saved/)).toBeVisible();
  await page.reload();
  await expect(defaultLocale).toHaveValue("en");
  await expect(english).toBeChecked();
  await expect(dutch).not.toBeChecked();

  // Back to how the other tests expect it.
  await defaultLocale.selectOption("nl");
  await save.click();
  await expect(form.getByText(/Opgeslagen|Saved/)).toBeVisible();
});

test("a settings field the server refuses is marked at that field", async ({ page }) => {
  await page.goto("/dashboard/settings");
  const street = page.locator("#street");
  const form = page.locator("form").filter({ has: street });
  // A right-to-left override reorders what readers see: refused by the API, not by the browser.
  await street.fill("Kerkstraat \u202e1");
  await form.getByRole("button", { name: /Opslaan|Save/ }).click();
  await expect(street).toHaveAttribute("aria-invalid", "true");
  await expect(street).toHaveAccessibleDescription(/klopt niet|not valid/);
  await expect(page.locator("#city")).not.toHaveAttribute("aria-invalid", "true");
});

test("admin pages give a visitor without a session nothing but a redirect", async ({ page, playwright }) => {
  await openVenue(page);
  await expect(page.getByRole("heading", { name: VENUE })).toBeVisible();
  const venuePath = new URL(page.url()).pathname;
  await page.getByRole("link", { name: PLAN }).click();
  await expect(page.getByRole("heading", { name: PLAN })).toBeVisible();
  const planPath = new URL(page.url()).pathname;
  await page.goto("/dashboard/tickets/events");
  await page.getByRole("link", { name: EVENT, exact: true }).click();
  await expect(page.getByRole("heading", { name: EVENT })).toBeVisible();
  const eventPath = new URL(page.url()).pathname;

  // The page title (generateMetadata) used to be in the body of the redirect.
  const visitor = await playwright.request.newContext({
    baseURL: `http://localhost:${E2E_PORT}`,
    storageState: { cookies: [], origins: [] },
  });
  for (const path of [venuePath, planPath, `${planPath}/edit`, eventPath]) {
    const res = await visitor.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(307);
    expect(res.headers().location, path).toContain("/dashboard/auth/login");
    const body = await res.text();
    for (const name of [VENUE, PLAN, EVENT]) expect(body, `${path} mentions ${name}`).not.toContain(name);
  }
  await visitor.dispose();
});
