import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

/**
 * What src/modules offers the rest of the code: each module's index.ts, plus the few files that cannot be
 * in it. Anything else in a module is its own business, so it can be moved or split without touching the
 * pages and routes. The modules themselves may reach into each other's files: a barrel that imports a
 * module which imports that barrel back is an import cycle (`pnpm lint:cycles`).
 */
const moduleEntries = {
  group: [
    "@/modules/*/**",
    // Needs Next.js (next/headers, cache()): for pages and route handlers only, so not in the barrel.
    "!@/modules/auth/session",
    "!@/modules/organization/request",
    // Renders mail with react-dom/server, which Next.js refuses in its bundles: the background worker only.
    "!@/modules/mail/worker",
  ],
  message: "Import a module through its index (@/modules/<name>); add what you need to its exports.",
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Domain logic stays framework-free so it can be tested and reused (design doc 02 §2.2).
  // src/seating is shared with the seat map in the browser, so no database either.
  {
    files: ["src/core/**", "src/seating/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["react", "react-dom", "react/*", "next", "next/*"], message: "Domain logic must not depend on React or Next.js." },
            { group: ["@/app/*", "@/components/*"], message: "Domain logic must not import UI code." },
            { group: ["@/db", "@/db/*"], message: "Domain logic must not use the database." },
            {
              group: ["@/modules/*", "@/server/*", "@/env", "@/lib/*"],
              message:
                "Rules in src/core and src/seating are pure: modules, process code and browser helpers build on them, not the other way round.",
            },
          ],
        },
      ],
    },
  },
  // The same for the modules that hold the rules and the database work: the mail worker and the
  // API use them without React or Next.js. What pages need per request is in
  // src/modules/organization/request.ts. Mail and PDF templates are JSX, and may name React types.
  {
    files: ["src/{db,modules}/**/*.{ts,tsx}"],
    // auth reads the session through next/headers for pages (src/modules/auth/session.ts).
    ignores: ["src/modules/auth/session.ts", "src/modules/organization/request.ts", "src/**/*.test.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["react", "react-dom", "react/*", "next", "next/*"],
              allowTypeImports: true,
              message: "Domain modules must not depend on React or Next.js (pages use src/modules/organization/request.ts).",
            },
            { group: ["@/app/*", "@/components/*"], message: "Domain modules must not import UI code." },
          ],
        },
      ],
    },
  },
  // Pages, components and API routes read and change data through src/modules, which keeps the
  // rules (and the transaction) in one place. Code outside src/modules uses a module through its
  // public way in (moduleEntries, below).
  {
    files: ["src/{app,components,lib,api,i18n}/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [{ group: ["@/db", "@/db/*"], message: "Use a function from src/modules instead of the database." }, moduleEntries],
        },
      ],
    },
  },
  {
    files: ["src/server/**/*.ts", "src/db/**/*.ts", "src/*.ts"],
    ignores: ["src/**/*.test.ts", "src/db/schema/**"],
    rules: { "no-restricted-imports": ["error", { patterns: [moduleEntries] }] },
  },
  // State at module level exists once per bundle, and Next.js loads the server code in more
  // than one: shared state goes through processState(). Not in src/seating: its caches only
  // keep what was worked out from an immutable layout, so one copy per bundle is harmless.
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", "src/server/process-state.ts", "src/seating/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...[
          "Program > VariableDeclaration[kind='let']",
          "Program > ExportNamedDeclaration > VariableDeclaration[kind='let']",
          "Program > VariableDeclaration > VariableDeclarator > NewExpression[callee.name=/^(Map|Set|WeakMap|WeakSet)$/]",
          "Program > ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > NewExpression[callee.name=/^(Map|Set|WeakMap|WeakSet)$/]",
          "Program > VariableDeclaration > VariableDeclarator > CallExpression[callee.name='createRateLimiter']",
        ].map((selector) => ({
          selector,
          message: "Module-level state exists once per bundle (Next.js has several): use processState() from @/server/process-state.",
        })),
      ],
    },
  },
  // Rules that need type information: a forgotten await is a bug that no test notices until
  // production. Async event handlers are normal in React, so those stay allowed.
  {
    files: ["src/**/*.{ts,tsx}", "e2e/**/*.ts", "test/**/*.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-unnecessary-type-assertion": "error",
    },
  },
  // Output goes through the logger (pino), not console.* — except in scripts and the place that
  // reports a failed start, before the logger can be trusted.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/api/export.ts", "src/db/seed*.ts", "src/server/startup.ts", "src/server/worker.ts", "src/**/*.test.ts"],
    rules: { "no-console": "error" },
  },
  // Mail templates render whole HTML documents outside Next.js (src/modules/mail).
  {
    files: ["src/modules/mail/**"],
    rules: { "@next/next/no-head-element": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "coverage/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "dist/**",
    "drizzle/**",
    // Generated by `pnpm api:export`.
    "src/api/openapi-types.ts",
    // Local tool state, git-ignored (.gitignore).
    ".vibe/**",
  ]),
]);

export default eslintConfig;
