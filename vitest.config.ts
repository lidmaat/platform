import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

// Values for env() in tests; DATABASE_URL is set per test file by test/setup-db.ts.
const testEnv = {
  NODE_ENV: "test",
  APP_URL: "http://localhost:3000",
  BETTER_AUTH_SECRET: "Tq7kP2vXb9LmZn4WcR8yHd1JsAf6UeGo3iNx0=",
  LOG_LEVEL: "silent",
  STORAGE_DIR: path.join(os.tmpdir(), "lidmaat-test-storage"),
  // As in production behind a proxy: X-Forwarded-For in a test request is the client (src/server/http.ts).
  TRUSTED_PROXIES: "10.0.0.1",
} as const;

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    // pnpm test:coverage: what the tests run, per file (text and a report in coverage/).
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/app/**", "src/components/ui/**", "src/i18n/messages/**"],
      reporter: ["text-summary", "html"],
    },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
          exclude: ["src/**/*.int.test.ts"],
          environment: "node",
        },
      },
      {
        extends: true,
        test: {
          // Needs Docker: starts PostgreSQL 18 with Testcontainers.
          name: "integration",
          include: ["src/**/*.int.test.ts"],
          environment: "node",
          env: testEnv,
          globalSetup: ["test/global-setup.ts"],
          setupFiles: ["test/setup-db.ts"],
          testTimeout: 20_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
