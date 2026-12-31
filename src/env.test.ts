import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

const base = {
  DATABASE_URL: "postgres://lidmaat:lidmaat@localhost:5432/lidmaat",
  BETTER_AUTH_SECRET: "Xk3pQ9vT2mLw8RcYh5NdJ1sGf4UeAo6iBz7n",
};

const production = {
  ...base,
  NODE_ENV: "production",
  APP_URL: "https://tickets.example.org",
  SMTP_URL: "smtp://user:pass@smtp.example.org:587",
  MAIL_FROM: "Tickets <tickets@example.org>",
  TRUSTED_PROXIES: "172.31.250.0/29",
};

describe("parseEnv", () => {
  it("defaults APP_URL and mail to localhost outside production", () => {
    const env = parseEnv(base);
    expect(env.APP_URL).toBe("http://localhost:3000");
    expect(env.SMTP_URL).toBe("smtp://localhost:1025");
    expect(env.MAIL_FROM).toBe("Lidmaat <noreply@localhost>");
  });

  it("requires APP_URL, SMTP_URL and MAIL_FROM in production", () => {
    for (const key of ["APP_URL", "SMTP_URL", "MAIL_FROM"] as const) {
      expect(() => parseEnv({ ...production, [key]: "" })).toThrow(new RegExp(key));
    }
    expect(parseEnv(production).APP_URL).toBe("https://tickets.example.org");
  });

  it("takes a sender nodemailer can use, also in the quotes docker run --env-file leaves around it", () => {
    for (const from of ["tickets@example.org", "Tickets <tickets@example.org>", '"Box, office" <tickets@example.org>']) {
      expect(parseEnv({ ...production, MAIL_FROM: from }).MAIL_FROM).toBe(from);
      expect(parseEnv({ ...production, MAIL_FROM: `"${from}"` }).MAIL_FROM).toBe(from);
    }
    for (const from of ["tickets@example.org Tickets", "Tickets <tickets@example.org", "@example.org", "tickets@", "a@b.be, c@d.be"]) {
      expect(() => parseEnv({ ...production, MAIL_FROM: from })).toThrow(/MAIL_FROM/);
    }
  });

  it("wants an https APP_URL in production, except on this machine itself", () => {
    expect(() => parseEnv({ ...production, APP_URL: "http://tickets.example.org" })).toThrow(/APP_URL/);
    expect(() => parseEnv({ ...production, APP_URL: "http://192.168.1.10:3000" })).toThrow(/APP_URL/);
    for (const local of ["http://localhost:3100", "http://127.0.0.1:3000", "http://[::1]:3000", "http://app.localhost"]) {
      expect(parseEnv({ ...production, APP_URL: local }).APP_URL).toBe(local);
    }
    expect(parseEnv({ ...base, APP_URL: "http://tickets.example.org" }).APP_URL).toBe("http://tickets.example.org");
  });

  it("strips trailing slashes from APP_URL", () => {
    expect(parseEnv({ ...base, APP_URL: "https://x.org/" }).APP_URL).toBe("https://x.org");
  });

  it("checks URL schemes", () => {
    expect(() => parseEnv({ ...base, DATABASE_URL: "mysql://x@localhost/lidmaat" })).toThrow(/DATABASE_URL/);
    expect(() => parseEnv({ ...base, SMTP_URL: "http://smtp.example.org" })).toThrow(/SMTP_URL/);
    expect(parseEnv({ ...base, DATABASE_URL: "postgresql://x@localhost/lidmaat" }).DATABASE_URL).toMatch(/^postgresql/);
  });

  it("refuses the placeholder secret from .env.example in production", () => {
    const placeholder = { BETTER_AUTH_SECRET: "change-me-change-me-change-me-change-me" };
    expect(() => parseEnv({ ...production, ...placeholder })).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => parseEnv({ ...base, ...placeholder })).not.toThrow();
  });

  it("refuses a secret without randomness in production", () => {
    const repeated = { BETTER_AUTH_SECRET: "ci-secret-ci-secret-ci-secret-ci-secret" };
    expect(() => parseEnv({ ...production, ...repeated })).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => parseEnv({ ...production, BETTER_AUTH_SECRET: "q3Zk9vXb2LmTn8WcR5yHd1PjA7sGf4UeKo6iNx0=" })).not.toThrow();
  });

  it("splits and validates TRUSTED_PROXIES", () => {
    expect(parseEnv(base).TRUSTED_PROXIES).toEqual([]);
    expect(parseEnv({ ...base, TRUSTED_PROXIES: "10.0.0.1, 172.16.0.0/12,fd00::/8," }).TRUSTED_PROXIES).toEqual([
      "10.0.0.1",
      "172.16.0.0/12",
      "fd00::/8",
    ]);
    expect(() => parseEnv({ ...base, TRUSTED_PROXIES: "caddy" })).toThrow(/TRUSTED_PROXIES/);
    expect(() => parseEnv({ ...base, TRUSTED_PROXIES: "10.0.0.0/33" })).toThrow(/TRUSTED_PROXIES/);
  });

  it("turns test payments on outside production only, and refuses them in production", () => {
    expect(parseEnv(base).TEST_PAYMENTS).toBe(true);
    expect(parseEnv({ ...base, TEST_PAYMENTS: "off" }).TEST_PAYMENTS).toBe(false);
    expect(parseEnv(production).TEST_PAYMENTS).toBe(false);
    expect(() => parseEnv({ ...production, TEST_PAYMENTS: "on" })).toThrow(/TEST_PAYMENTS/);
  });

  it("refuses a catch-all TRUSTED_PROXIES range in production", () => {
    expect(() => parseEnv({ ...production, TRUSTED_PROXIES: "0.0.0.0/0" })).toThrow(/TRUSTED_PROXIES/);
    expect(() => parseEnv({ ...base, TRUSTED_PROXIES: "0.0.0.0/0" })).not.toThrow();
  });

  it("requires TRUSTED_PROXIES in production, except on this machine itself", () => {
    expect(() => parseEnv({ ...production, TRUSTED_PROXIES: "" })).toThrow(/TRUSTED_PROXIES/);
    expect(() => parseEnv({ ...production, TRUSTED_PROXIES: "", APP_URL: "http://localhost:3100" })).not.toThrow();
    expect(() => parseEnv({ ...base, TRUSTED_PROXIES: "" })).not.toThrow();
  });
});

describe("EXTRA_DOMAINS", () => {
  const withApp = { ...base, APP_URL: "https://plank.lidmaat.app" };
  it("makes the own addresses trusted origins", () => {
    const env = parseEnv({ ...withApp, EXTRA_DOMAINS: "tickets.deplanken.be, Deplanken.be" });
    expect(env.TRUSTED_ORIGINS).toEqual(["https://plank.lidmaat.app", "https://tickets.deplanken.be", "https://deplanken.be"]);
  });
  it("is empty by default and refuses what is no host name", () => {
    expect(parseEnv(withApp).TRUSTED_ORIGINS).toEqual(["https://plank.lidmaat.app"]);
    expect(() => parseEnv({ ...withApp, EXTRA_DOMAINS: "https://x.be/path" })).toThrow();
  });

  it("leaves the dashboard out: it is trusted for single sign-on only (src/modules/auth/index.ts)", () => {
    const env = parseEnv({ ...withApp, DASHBOARD_PUBLIC_KEY: "1:abcdefghijklmnop", DASHBOARD_ORIGIN: "https://lidmaat.be/" });
    expect(env.TRUSTED_ORIGINS).toEqual(["https://plank.lidmaat.app"]);
    expect(env.DASHBOARD_ORIGIN).toBe("https://lidmaat.be");
  });

  it("refuses half a dashboard connection, in development too", () => {
    expect(() => parseEnv({ ...withApp, DASHBOARD_ORIGIN: "https://lidmaat.be" })).toThrow("go together");
  });
});
