import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
  // No "X-Powered-By: Next.js" in responses.
  poweredByHeader: false,
  // A server with only the files it needs (.next/standalone), completed by scripts/standalone.ts for the worker;
  // the Docker image is built from it.
  output: "standalone",
  // Opening the dev server through a tunnel (e.g. for payment callbacks) is allowed from the host in APP_URL.
  allowedDevOrigins: process.env.APP_URL ? [new URL(process.env.APP_URL).hostname] : [],
  // Loaded from node_modules at runtime instead of bundled (worker threads, native deps).
  serverExternalPackages: ["pino", "pino-pretty", "pg", "pg-boss", "@react-pdf/renderer"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

// UI texts per language (src/i18n, design doc 02 §2.7).
export default createNextIntlPlugin("./src/i18n/request.ts")(nextConfig);
