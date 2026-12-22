import { AxeBuilder } from "@axe-core/playwright";
import { test as base, expect, type Page } from "@playwright/test";

// The first administrator the end-to-end tests create (e2e/setup.spec.ts) and sign in with.
export const ADMIN = { name: "Test Beheerder", email: "beheer@e2e.lidmaat.test", password: "e2e-wachtwoord-123" };
export const AUTH_FILE = "e2e/.auth/admin.json";

// The Playwright test with one extra check after each test: the page broke no rule of the
// Content-Security-Policy (src/server/http.ts). A blocked script, style or image
// often fails silently, so the console is the place to look.

export const test = base.extend<{ cspViolations: void }>({
  cspViolations: [
    async ({ page }, use) => {
      const violations: string[] = [];
      page.on("console", (message) => {
        if (message.text().includes("Content Security Policy")) violations.push(message.text());
      });
      await use();
      expect(violations, "Content-Security-Policy violations").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/**
 * WCAG 2.2 A/AA on the page as it is now: any axe violation fails the test. axe's best-practice rules (region,
 * page-has-heading-one) are not part of the target.
 */
export async function expectNoViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
}
