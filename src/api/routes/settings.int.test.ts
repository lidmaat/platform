import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { auditLog, organization } from "@/db/schema";
import { apiCall, resetDatabase, signInAs } from "@test/helpers";
import { createApi } from "../app";

const api = createApi();
const call = (method: "GET" | "PATCH", cookie?: string, body?: object) => apiCall(api, method, "/settings", { cookie, body });

beforeEach(async () => {
  await resetDatabase();
  await db()
    .insert(organization)
    .values({ name: "De Planken", defaultLocale: "nl", enabledLocales: ["nl", "en"] });
});

describe("/settings", () => {
  it("needs settings.manage", async () => {
    expect((await call("GET")).status).toBe(401);
    expect((await call("GET", await signInAs("board"))).status).toBe(403);
  });

  it("answers not_set_up when there is no organization", async () => {
    const admin = await signInAs("admin");
    await db().delete(organization);
    const res = await call("GET", admin);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "not_set_up" });
  });

  it("returns the current settings", async () => {
    const res = await call("GET", await signInAs("admin"));
    expect(await res.json()).toMatchObject({
      name: "De Planken",
      defaultLocale: "nl",
      enabledLocales: ["nl", "en"],
      timezone: "Europe/Brussels",
      brandColor: null,
    });
  });

  it("saves only the given fields, normalized", async () => {
    const res = await call("PATCH", await signInAs("admin"), {
      displayName: { nl: "  De Planken ", en: "" },
      legalForm: "vzw",
      enterpriseNumber: "BE 0403 170 701",
      vatLiable: true,
      vatNumber: "be 0403.170.701",
      address: { street: "Kerkstraat 1", postalCode: "9000", city: "Gent", country: "be" },
      brandColor: "#0E5A66",
      websiteUrl: "https://www.deplanken.be",
      termsUrl: "https://www.deplanken.be/voorwaarden",
      privacyUrl: "https://www.deplanken.be/privacy",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      name: "De Planken",
      displayName: { nl: "De Planken" },
      enterpriseNumber: "0403.170.701",
      vatNumber: "BE0403170701",
      address: { country: "BE" },
      brandColor: "#0e5a66",
      termsUrl: "https://www.deplanken.be/voorwaarden",
      privacyUrl: "https://www.deplanken.be/privacy",
    });
  });

  it("stores a time zone one way, and refuses a fixed offset", async () => {
    const cookie = await signInAs("admin");
    expect(await (await call("PATCH", cookie, { timezone: "europe/amsterdam" })).json()).toMatchObject({ timezone: "Europe/Amsterdam" });
    const res = await call("PATCH", cookie, { timezone: "+01:00" });
    expect(res.status).toBe(400);
    expect((await db().select().from(organization))[0]!.timezone).toBe("Europe/Amsterdam");
  });

  it("keeps the default language enabled", async () => {
    const res = await call("PATCH", await signInAs("admin"), { defaultLocale: "en", enabledLocales: ["nl"] });
    expect(await res.json()).toMatchObject({ defaultLocale: "en", enabledLocales: ["nl", "en"] });
  });

  it("clears a field with null", async () => {
    const cookie = await signInAs("admin");
    await call("PATCH", cookie, { websiteUrl: "https://www.deplanken.be" });
    expect(await (await call("PATCH", cookie, { websiteUrl: null })).json()).toMatchObject({ websiteUrl: null });
  });

  it("saves and clears the contact address", async () => {
    const cookie = await signInAs("admin");
    expect(await (await call("PATCH", cookie, { contactEmail: " info@deplanken.be " })).json()).toMatchObject({
      contactEmail: "info@deplanken.be",
    });
    expect(await (await call("PATCH", cookie, { contactEmail: null })).json()).toMatchObject({ contactEmail: null });
  });

  it("saves how long a basket is kept next to the VAT rate, within the bounds", async () => {
    const cookie = await signInAs("admin");
    expect(await (await call("GET", cookie)).json()).toMatchObject({ seatHoldMinutes: 10 });
    await call("PATCH", cookie, { defaultVatRate: 21 });
    expect(await (await call("PATCH", cookie, { seatHoldMinutes: 25 })).json()).toMatchObject({ seatHoldMinutes: 25, defaultVatRate: 21 });
    expect(await (await call("PATCH", cookie, { defaultVatRate: 12 })).json()).toMatchObject({ seatHoldMinutes: 25, defaultVatRate: 12 });
    for (const minutes of [1, 61, 7.5, null]) expect((await call("PATCH", cookie, { seatHoldMinutes: minutes })).status).toBe(400);
    const audit = await db().select({ changes: auditLog.changes }).from(auditLog).where(eq(auditLog.action, "settings.update"));
    expect(audit).toContainEqual({ changes: { seatHoldMinutes: { from: 10, to: 25 } } });
  });

  it("rejects invalid values per field", async () => {
    const res = await call("PATCH", await signInAs("admin"), {
      name: "",
      enterpriseNumber: "0403.170.702",
      timezone: "Mars/Olympus",
      brandColor: "red",
      contactEmail: "info@deplanken.be, evil@example.com",
      websiteUrl: "javascript:alert(1)",
      termsUrl: "http://localhost/terms",
      privacyUrl: "javascript:alert(1)",
    });
    expect(res.status).toBe(400);
    const { code, errors } = (await res.json()) as { code: string; errors: { path: string }[] };
    expect(code).toBe("invalid_request");
    expect(errors.map((e) => e.path).sort()).toEqual([
      "brandColor",
      "contactEmail",
      "enterpriseNumber",
      "name",
      "privacyUrl",
      "termsUrl",
      "timezone",
      "websiteUrl",
    ]);
  });
});
