import { createHash, randomBytes } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { Client } from "pg";
import { ADMIN, expect, test } from "./helpers";
import { E2E_PORT } from "../playwright.config";

// Everything behind a login is under /dashboard (design doc 14 §4): a visitor without a session goes to the login from every
// path there, existing or not; a login without a staff role gets the dashboard, but no Tickets, and a 404 on a staff
// page: the same page as for a path that does not exist (V5).

const BASE = `http://localhost:${E2E_PORT}`;
const MEMBER = { name: "Lotte Lid", email: "lotte@e2e.lidmaat.test", password: "e2e-wachtwoord-lotte" };
const NOT_FOUND = "Deze pagina bestaat niet";

/** The admin's session (storageState), with the Origin a browser sends: the API refuses cookies from elsewhere. */
async function asAdmin(request: APIRequestContext, method: "GET" | "POST" | "DELETE", path: string, data?: object) {
  const res = await request.fetch(`/api/v1${path}`, { method, data, headers: { origin: BASE } });
  expect(res.ok(), `${method} ${path}: ${res.status()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}

/**
 * A login that had a staff role and lost it: invited as staff, accepted, then removed. The invite's token only goes out
 * by mail (none in these tests), so the test sets a token it knows in the database.
 */
async function loginWithoutRole(request: APIRequestContext, newRequest: () => Promise<APIRequestContext>) {
  const { roles } = await asAdmin(request, "GET", "/roles");
  const scanner = roles.find((r: { key: string | null }) => r.key === "scanner");
  await asAdmin(request, "POST", "/staff/invites", { email: MEMBER.email, roleId: scanner.id });

  // The same shape as a real one (32 random bytes, base64url).
  const token = randomBytes(32).toString("base64url");
  const db = new Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  try {
    await db.query("update staff_invite set token_hash = $1 where email = $2", [
      createHash("sha256").update(token).digest("hex"),
      MEMBER.email,
    ]);
  } finally {
    await db.end();
  }

  const visitor = await newRequest();
  const accepted = await visitor.post(`/api/v1/invites/${token}/accept`, { data: { name: MEMBER.name, password: MEMBER.password } });
  expect(accepted.status(), await accepted.text()).toBe(200);
  await visitor.dispose();

  const { staff } = await asAdmin(request, "GET", "/staff");
  const member = staff.find((s: { email: string }) => s.email === MEMBER.email);
  await asAdmin(request, "DELETE", `/staff/${member.id}`);
}

test("a visitor without a session goes to the login from any dashboard path", async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  for (const path of ["/dashboard", "/dashboard/tickets/orders", "/dashboard/bestaat-niet"]) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/dashboard\/auth\/login$/);
  }
  await context.close();
});

test("on a phone the menu closes after every link in it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/dashboard/tickets/orders");
  const menu = page.locator("[data-sidebar=sidebar][data-mobile=true]");
  const open = async () => {
    await page.getByRole("button", { name: "Zijbalk tonen of verbergen" }).first().click();
    await expect(menu).toBeVisible();
  };
  await open();
  await menu.getByRole("link", { name: /Lidmaat/ }).click();
  await expect(menu).toBeHidden();
  await open();
  await menu.getByRole("button", { name: ADMIN.name }).click();
  await page.getByRole("menuitem", { name: "Accountinstellingen" }).click();
  await expect(menu).toBeHidden();
  await expect(page).toHaveURL(/\/dashboard\/account$/);
});

test("an address with something that only looks like an id is a missing page", async ({ page }) => {
  const id = "-".repeat(36);
  for (const path of [`venues/${id}`, `seating-plans/${id}`, `seating-plans/${id}/edit`, `orders/${id}`]) {
    await page.goto(`/dashboard/tickets/${path}`);
    await expect(page.getByText(NOT_FOUND).first(), path).toBeVisible();
  }
});

test("a login without a staff role gets the dashboard, but no Tickets, and staff pages look like missing ones", async ({
  request,
  browser,
  playwright,
}) => {
  await loginWithoutRole(request, () => playwright.request.newContext({ baseURL: BASE, storageState: { cookies: [], origins: [] } }));

  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/dashboard/auth/login");
  await page.getByLabel("E-mailadres").fill(MEMBER.email);
  await page.getByLabel("Wachtwoord").fill(MEMBER.password);
  // Every test signs in from the same address: e2e/setup.spec.ts did so a moment ago, and the sign-in limit (a few per
  // 10 s per address, Better Auth) may still refuse. Then try again, as a person would after the message.
  await expect(async () => {
    await page.getByRole("button", { name: "Inloggen" }).click();
    await page.waitForURL(/\/dashboard$/, { timeout: 2_000 });
  }).toPass({ intervals: [2_000, 4_000], timeout: 25_000 });
  await expect(page.getByRole("heading", { name: `Hallo ${MEMBER.name}` })).toBeVisible();

  // The menu shows what you may see and nothing else.
  const menu = page.locator("[data-sidebar=sidebar]").first();
  await expect(menu.getByRole("link", { name: "Overzicht" })).toBeVisible();
  for (const name of ["Bestellingen", "Evenementen", "Instellingen"]) await expect(menu.getByRole("link", { name })).toHaveCount(0);

  // Your own account works without a role.
  await page.goto("/dashboard/account");
  await expect(page.getByRole("button", { name: "Aanzetten" })).toBeVisible();

  // A staff page and a path that does not exist look the same: the not-found page inside the frame. The frame streams
  // (loading.tsx), so both answer 200 with noindex rather than 404; what matters is that they cannot be told apart.
  const statuses = new Set<number | undefined>();
  for (const path of ["/dashboard/tickets/orders", "/dashboard/settings", "/dashboard/bestaat-niet", "/dashboard/x/y/z"]) {
    statuses.add((await page.goto(path))?.status());
    await expect(page.getByRole("heading", { name: NOT_FOUND }), path).toBeVisible();
    await expect(page.locator("meta[name=robots][content*=noindex]").first(), path).toBeAttached();
  }
  expect([...statuses]).toHaveLength(1);
  await context.close();
});
