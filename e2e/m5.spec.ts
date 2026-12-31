import { expect, expectNoViolations, test } from "./helpers";

// Milestone 5 at the door (design doc 12 M5.5): two seats sold at the box office, then found by the buyer's name in the scan
// mode of the scan page: the first let in (green), the second with "let the rest in", then the first again (orange,
// already in). The browser here has no camera, so this is also the path for a phone without one; the QR path sends the
// same request with `qr` instead of `code`.
// Builds on e2e/m1.spec.ts (the published event Pinokkio on a seating plan), which runs before it.

test.describe.configure({ mode: "serial" });

const year = new Date().getFullYear() + 1;
const SELL = `/dashboard/tickets/events/pinokkio/${year}-03-14-2000/sell`;
const BUYER = { first: "Mila", last: "Verstraeten" };

test("two seats sold at the box office", async ({ page }) => {
  await page.goto(SELL);
  await page.getByRole("button", { name: /^Rij A, stoel 1,/ }).click();
  await page.getByRole("button", { name: /^Rij A, stoel 2,/ }).click();
  await page.getByLabel("Voornaam").fill(BUYER.first);
  await page.getByLabel("Naam", { exact: true }).fill(BUYER.last);
  await page.getByRole("button", { name: /cash ontvangen/ }).click();
  await expect(page.getByText(/Bestelling .* verkocht/)).toBeVisible();
  // The focus goes along with the result and the next sale: one Tab away is the first thing to do.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Tickets tonen" })).toBeFocused();
  await page.getByRole("button", { name: "Nieuwe verkoop" }).click();
  await expect(page.locator("form:focus")).toHaveCount(1);
});

test("a ticket found by name at the door: let in with the rest of its order, then already in", async ({ page }) => {
  await page.goto("/dashboard/tickets/scan");
  await expect(page.getByText(/Pinokkio/).first()).toBeVisible();
  const start = page.getByRole("button", { name: "Scanmodus starten" });
  await start.click();
  const mode = page.getByRole("region", { name: "Scanmodus" });
  // The focus is in the scan mode, and the page behind it cannot be reached.
  await expect(mode).toBeFocused();
  await expect(page.locator("body > [inert]").filter({ hasText: "Scanmodus starten" })).toHaveCount(1);
  // No camera in this browser: the screen says where to go instead.
  await expect(mode.getByText("Zoek het ticket met de zoekknop bovenaan: op naam, bestelnummer of ticketcode.")).toBeVisible();

  /** Opens the search over the scan mode and types `q`; returns the search dialog. */
  const find = async (q: string) => {
    await mode.getByRole("button", { name: "Ticket zoeken" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("searchbox", { name: "Of zoek een ticket" }).fill(q);
    return dialog;
  };

  let dialog = await find(BUYER.last);
  await expect(dialog.getByRole("status").filter({ hasText: "2 tickets gevonden" })).toBeVisible();
  await dialog
    .getByRole("button", { name: new RegExp(BUYER.last) })
    .first()
    .click();
  await expect(mode.getByRole("heading", { name: "Mag binnen" })).toBeVisible();
  // The result screens carry meaning by colour: axe checks the contrast of green and orange too.
  await expectNoViolations(page);

  // The other ticket of the order is listed, and the button at the bottom lets it in too.
  await expect(mode.getByText("1 van 2 binnen")).toBeVisible();
  await mode.getByRole("button", { name: "1 ander ticket ook binnenlaten" }).click();
  await expect(mode.getByText("2 van 2 binnen")).toBeVisible();
  await mode.getByRole("button", { name: "Volgende" }).click();
  await expect(mode.getByRole("heading", { name: "Klaar om te scannen" })).toBeVisible();

  // The same ticket again: both show as in, and scanning one says so (orange, with when and by whom).
  dialog = await find(BUYER.last);
  const scanned = dialog.getByRole("button", { name: new RegExp(`${BUYER.last}.*binnen`) });
  await expect(scanned).toHaveCount(2);
  await scanned.first().click();
  await expect(mode.getByRole("heading", { name: "Al binnen" })).toBeVisible();
  await expect(mode.getByText(/Eerste scan om/)).toBeVisible();
  // The search dialog fades out first: axe would otherwise measure the contrast mid-animation.
  await expect(dialog).toBeHidden();
  await expectNoViolations(page);

  // A typed code that is no ticket: nothing found, nothing scanned.
  dialog = await find("geen-ticket-xyz");
  await expect(dialog.getByRole("status").filter({ hasText: "Geen resultaten gevonden" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Leaving takes holding Stop: a tap does nothing.
  const stop = mode.getByRole("button", { name: "Stoppen" });
  await stop.click();
  await expect(mode).toBeVisible();
  await stop.hover();
  await page.mouse.down();
  await expect(mode).toBeHidden();
  await page.mouse.up();
  await expect(start).toBeFocused();

  // A click from assistive technology cannot be held: it leaves at once.
  await start.click();
  await stop.dispatchEvent("click");
  await expect(mode).toBeHidden();
});

test("the extras of an order show after scanning its ticket, and are handed out one by one", async ({ page, baseURL }) => {
  const headers = { origin: baseURL! };
  const performances = (await (await page.request.get("/api/v1/scan/performances")).json()) as { eventId: string; eventSlug: string }[];
  const { eventId } = performances.find((p) => p.eventSlug === "pinokkio")!;
  const extra = await page.request.post(`/api/v1/events/${eventId}/extras`, {
    headers,
    data: { name: { nl: "Drankje" }, priceCents: 250 },
  });
  expect(extra.status()).toBe(201);
  await page.goto(SELL);
  await page.getByRole("button", { name: /^Rij A, stoel 3,/ }).click();
  await page.getByRole("button", { name: /^Rij A, stoel 4,/ }).click();
  await page.getByLabel("Drankje").fill("2");
  await page.getByLabel("Voornaam").fill("Joris");
  await page.getByLabel("Naam", { exact: true }).fill("Dewulf");
  await page.getByRole("button", { name: /cash ontvangen/ }).click();
  await expect(page.getByText(/Bestelling .* verkocht/)).toBeVisible();

  await page.goto("/dashboard/tickets/scan");
  await page.getByRole("button", { name: "Scanmodus starten" }).click();
  const mode = page.getByRole("region", { name: "Scanmodus" });
  const pick = async (name: RegExp) => {
    await mode.getByRole("button", { name: "Ticket zoeken" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("searchbox", { name: "Of zoek een ticket" }).fill("Dewulf");
    await dialog.getByRole("button", { name }).first().click();
    await expect(dialog).toBeHidden();
  };
  await pick(/Dewulf(?!.*\(extra\))/);
  await expect(mode.getByRole("heading", { name: "Mag binnen" })).toBeVisible();
  const extras = mode.getByRole("region", { name: "Extra's" });
  await expect(extras.getByText("nog niet uitgegeven")).toHaveCount(2);
  await expectNoViolations(page);

  // Letting the rest in leaves the extras alone, and they do not count as people.
  await mode.getByRole("button", { name: "1 ander ticket ook binnenlaten" }).click();
  await expect(mode.getByText("2 van 2 binnen")).toBeVisible();
  await expect(extras.getByText("nog niet uitgegeven")).toHaveCount(2);

  await extras.getByRole("button", { name: "Uitgeven: Drankje" }).first().click();
  await expect(extras.getByText(/^uitgegeven om/)).toHaveCount(1);
  await expect(mode.getByText("2 van 2 binnen")).toBeVisible();

  // The code of an extra itself: it is handed out, and the order's extras show with it.
  await pick(/\(extra\).*Scannen/);
  await expect(mode.getByRole("heading", { name: "Extra uitgeven" })).toBeVisible();
  await expect(extras.getByText(/^uitgegeven om/)).toHaveCount(2);
  await expect(extras.getByRole("button")).toHaveCount(0);
});
