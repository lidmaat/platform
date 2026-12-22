import pino from "pino";
import { parseEnv } from "@/env";

// The level and the pretty output come from the validated environment (src/env.ts), read here
// without env()'s cache: this runs when the module loads, before tests or startup set things up. When the
// environment is invalid the logger still has to work, to say so: it falls back to the defaults
// and startup reports the problem (src/server/startup.ts).
function settings(): { level: pino.Level | "silent"; pretty: boolean } {
  try {
    const { LOG_LEVEL, NODE_ENV } = parseEnv(process.env);
    return { level: LOG_LEVEL, pretty: NODE_ENV === "development" };
  } catch {
    return { level: "info", pretty: false };
  }
}

const { level, pretty } = settings();

export const logger = pino({
  level,
  // Never in a log line, whatever object ends up there.
  redact: {
    paths: [
      "password",
      "*.password",
      "token",
      "*.token",
      "secret",
      "*.secret",
      "authorization",
      "*.authorization",
      "cookie",
      "*.cookie",
      "*.headers.authorization",
      "*.headers.cookie",
    ],
    censor: "[redacted]",
  },
  ...(pretty ? { transport: { target: "pino-pretty", options: { colorize: true } } } : {}),
});
