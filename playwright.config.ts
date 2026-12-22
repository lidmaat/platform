import { defineConfig, devices } from "@playwright/test";

// End-to-end tests (M1 step 12): the built app (`pnpm build` first) against a fresh
// PostgreSQL in a container, in Chromium. e2e/global-setup.ts starts both. Locally the
// browsers come from nixpkgs (flake.nix); in CI from `playwright install`.

export const E2E_PORT = 3100;

export default defineConfig({
  testDir: "e2e",
  // One database for the whole run, built up step by step: one test at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL: `http://localhost:${E2E_PORT}`,
    locale: "nl-BE",
    timezoneId: "Europe/Brussels",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "setup", testMatch: /setup\.spec\.ts/ },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], storageState: "e2e/.auth/admin.json" },
      dependencies: ["setup"],
      testIgnore: /setup\.spec\.ts/,
    },
  ],
});
