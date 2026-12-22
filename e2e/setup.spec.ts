import { ADMIN, AUTH_FILE, expect, test } from "./helpers";
import { totp } from "@test/totp";
import { SETUP_TOKEN } from "./global-setup";

// A new instance: installing it (organization + first administrator), signing in, and the
// two-step verification an administrator is advised (not forced) to turn on.
// The signed-in session is kept for the other tests (playwright.config.ts, project "setup").

test("install a new instance and sign in", async ({ page, context }) => {
  await page.goto("/setup");
  await expect(page.getByText("Lidmaat installeren")).toBeVisible();
  await page.getByLabel("Setup-code").fill(SETUP_TOKEN);
  await page.getByLabel("Naam", { exact: true }).first().fill("Toneelschool De Planken vzw");
  await page.locator("#name").fill(ADMIN.name);
  await page.getByLabel("E-mailadres").fill(ADMIN.email);
  await page.getByLabel("Wachtwoord", { exact: true }).fill(ADMIN.password);
  await page.getByLabel("Herhaal wachtwoord").fill(ADMIN.password);
  await page.getByRole("button", { name: "Installeren" }).click();
  await page.waitForURL(/\/dashboard$/);

  // Installing twice is not possible: the page sends you on.
  await page.goto("/setup");
  await expect(page).not.toHaveURL(/\/setup/);
  await expect(page.getByText("Lidmaat installeren")).toHaveCount(0);

  // Sign in again, as anyone would the next time.
  await context.clearCookies();
  await page.goto("/dashboard");
  await page.waitForURL("**/dashboard/auth/login**");
  await page.getByLabel("E-mailadres").fill(ADMIN.email);
  await page.getByLabel("Wachtwoord").fill("fout-wachtwoord-123");
  await page.getByRole("button", { name: "Inloggen" }).click();
  await expect(page.getByText("E-mailadres of wachtwoord klopt niet.")).toBeVisible();
  await page.getByLabel("Wachtwoord").fill(ADMIN.password);
  await page.getByRole("button", { name: "Inloggen" }).click();

  // An administrator without 2FA gets the whole admin, with a reminder that leads to the account page.
  await page.waitForURL(/\/dashboard$/);
  const reminder = page.getByText("Zet tweestapsverificatie aan", { exact: true });
  await expect(reminder).toBeVisible();
  await page.goto("/dashboard/tickets/venues");
  await expect(page).toHaveURL(/\/dashboard\/tickets\/venues$/);
  await page.goto("/dashboard/account");

  await page.getByRole("button", { name: "Aanzetten" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Je wachtwoord").fill(ADMIN.password);
  await dialog.getByRole("button", { name: "Verder" }).click();
  await dialog.getByText("Kun je niet scannen?").click();
  const secret = (await dialog.locator("code").textContent())!.trim();
  await dialog.getByLabel("Code uit de app").fill(totp(secret));
  await dialog.getByRole("button", { name: "Bevestigen" }).click();
  await dialog.getByRole("button", { name: "Ik heb ze bewaard" }).click();

  await page.goto("/dashboard");
  await expect(reminder).toHaveCount(0);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByText(ADMIN.name).first()).toBeVisible();

  await context.storageState({ path: AUTH_FILE });
});
