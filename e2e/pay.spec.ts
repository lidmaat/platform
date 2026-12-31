import type { Browser, Page } from "@playwright/test";
import { expect, test } from "./helpers";

// From the checkout to the payment in one click. The end-to-end server runs as production, where the test provider is
// refused, so the answer that starts a payment is made up here; the payments themselves are tested in
// src/modules/payments/payments.int.test.ts.

test.describe.configure({ mode: "serial" });

const year = new Date().getFullYear() + 1;
const PAY_PAGE = "https://pay.example.test/checkout";
let date: string;

test("an event with a paid ticket and free places", async ({ page, baseURL }) => {
  const post = async (path: string, data: object) => {
    const res = await page.request.post(`/api/v1${path}`, { headers: { origin: baseURL! }, data });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json().catch(() => ({}));
  };
  // Publishing something with a price needs a way to pay. Saving a key does not call the provider.
  const provider = await page.request.put("/api/v1/payment-providers/bancontact_pay", {
    headers: { origin: baseURL! },
    data: { mode: "test", enabled: true, settings: { apiKey: "made-up-for-this-test" } },
  });
  expect(provider.ok(), await provider.text()).toBe(true);
  const { id, slug } = await post("/events", { title: { nl: "Betaalavond" } });
  await post(`/events/${id}/ticket-types`, { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 });
  await post(`/events/${id}/performances`, { startsAt: `${year}-05-08T20:00:00+02:00`, capacity: 20 });
  await post(`/events/${id}/status`, { status: "published" });
  const found = await (await page.request.get(`/api/v1/events/${id}`)).json();
  date = `/e/${slug}/${found.performances[0].slug}`;
});

/** A visitor who orders one ticket and presses "continue to payment"; `answer` is what starting the payment says. */
async function order(browser: Browser, answer: { checkoutUrl: string | null; qrPayload: string | null }) {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page: Page = await context.newPage();
  let started = 0;
  await page.route("**/api/v1/orders/*/payments", (route) => {
    started++;
    return route.fulfill({ json: { status: "pending", expiresAt: null, ...answer } });
  });
  await page.route(`${PAY_PAGE}**`, (route) => route.fulfill({ contentType: "text/html", body: "<h1>Bank</h1>" }));
  await page.goto(date);
  await page.getByRole("button", { name: "Een Volwassene meer" }).click();
  await page.getByRole("link", { name: "Naar afrekenen" }).first().click();
  await page.getByLabel("Voornaam").fill("Noor");
  await page.getByLabel("Achternaam").fill("Claes");
  await page.getByLabel("E-mailadres", { exact: true }).fill("noor@e2e.lidmaat.test");
  await page.getByLabel("E-mailadres nogmaals").fill("noor@e2e.lidmaat.test");
  await page.getByRole("checkbox", { name: /akkoord/ }).check();
  await page.getByRole("button", { name: "Verder naar betalen" }).click();
  return { page, started: () => started };
}

test("one click from the checkout to the payment page, and back to a button", async ({ browser }) => {
  const { page, started } = await order(browser, { checkoutUrl: PAY_PAGE, qrPayload: null });
  await expect(page.getByRole("heading", { name: "Bank" })).toBeVisible();
  expect(started()).toBe(1);

  // Coming back does not send the buyer away again: they choose.
  await page.goBack();
  await expect(page.getByRole("heading", { name: /^Bestelling / })).toBeVisible();
  await expect(page).not.toHaveURL(/#/);
  await expect(page.getByRole("button", { name: "Betalen" })).toBeEnabled();
  expect(started()).toBe(1);
  await page.context().close();
});

test("one click from the checkout to the QR code of a payment app", async ({ browser }) => {
  const { page } = await order(browser, { checkoutUrl: null, qrPayload: "https://pay.example.test/qr/1" });
  await expect(page.getByRole("img", { name: "QR-code om te betalen" })).toBeVisible();
  await page.context().close();
});
