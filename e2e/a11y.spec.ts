import { expect, expectNoViolations, test } from "./helpers";

// WCAG 2.2 AA on the pages every visitor or staff member meets first (audit 2026-12-04, accessibility lens):
// any axe violation fails the test, so new pages cannot quietly drop below AA. The buyer's pages (event, seating
// plan, checkout, order) and the orders and scanner pages are checked on the way in e2e/m2-buyer.spec.ts.

test("the public start page has no axe violations", async ({ page }) => {
  await page.goto("/");
  await expectNoViolations(page);
});

test("the dashboard home has no axe violations", async ({ page }) => {
  await page.goto("/dashboard");
  await expectNoViolations(page);
});

test("the login page has no axe violations", async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/dashboard/auth/login");
  await expectNoViolations(page);
});

test("single sign-on of an account with two-step verification ends on the code screen, without axe violations", async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/dashboard/auth/login?step=code");
  await expect(page.getByLabel("Code", { exact: true })).toBeVisible();
  await expectNoViolations(page);
});
