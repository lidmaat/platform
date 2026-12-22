import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { organization, role, setupCode, staff, user } from "@/db/schema";
import { ensureSetupCode } from "@/modules/setup";
import { resetDatabase } from "@test/helpers";
import { createApi } from "../app";

const api = createApi();
const ORIGIN = "http://localhost:3000";

const validBody = async (overrides: Record<string, unknown> = {}) => ({
  setupCode: await ensureSetupCode(),
  organization: { name: "Toneelschool De Planken vzw", defaultLocale: "nl", enabledLocales: ["nl", "en"] },
  admin: { name: "An Peeters", email: "An@DePlanken.be", password: "a-long-enough-password" },
  ...overrides,
});

const postSetup = (body: unknown, headers: Record<string, string> = {}) =>
  api.request(`${ORIGIN}/api/v1/setup`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

beforeEach(resetDatabase);

describe("POST /setup", () => {
  it("creates the organization and the first admin, who is the owner", async () => {
    const res = await postSetup(await validBody());
    expect(res.status).toBe(201);
    const body = (await res.json()) as { admin: { id: string; email: string } };
    expect(body).toMatchObject({ organization: { name: "Toneelschool De Planken vzw" }, admin: { email: "an@deplanken.be" } });

    const [org] = await db().select().from(organization);
    expect(org).toMatchObject({ name: "Toneelschool De Planken vzw", defaultLocale: "nl", enabledLocales: ["nl", "en"] });
    const [admin] = await db()
      .select({ role: role.key, isOwner: staff.isOwner })
      .from(staff)
      .innerJoin(role, eq(role.id, staff.roleId))
      .where(eq(staff.userId, body.admin.id));
    // The first admin is the owner (src/modules/staff/index.ts).
    expect(admin).toEqual({ role: "admin", isOwner: true });
  });

  it("accepts the code as a Bearer token (management platform)", async () => {
    const { setupCode, ...rest } = await validBody();
    const res = await postSetup(rest, { authorization: `Bearer ${setupCode}` });
    expect(res.status).toBe(201);
  });

  it("accepts a code printed by another web process", async () => {
    // What another process does at its start: its own code, stored only as a hash.
    const other = "7KQ2-M9XA-4HTR-B3ZP";
    await db()
      .insert(setupCode)
      .values({ codeHash: createHash("sha256").update("7KQ2M9XA4HTRB3ZP").digest("hex") });
    expect((await postSetup(await validBody({ setupCode: other }))).status).toBe(201);
    // Setup is done: no code is kept.
    expect(await db().select().from(setupCode)).toHaveLength(0);
  });

  it("accepts the code in lower case without dashes", async () => {
    const code = (await ensureSetupCode())!.toLowerCase().replaceAll("-", "");
    expect((await postSetup(await validBody({ setupCode: code }))).status).toBe(201);
  });

  it("always enables the default language", async () => {
    const res = await postSetup(await validBody({ organization: { name: "X", defaultLocale: "en", enabledLocales: ["nl"] } }));
    expect(res.status).toBe(201);
    const [org] = await db().select().from(organization);
    expect(org?.enabledLocales).toEqual(["nl", "en"]);
  });

  it("refuses a wrong code", async () => {
    const res = await postSetup(await validBody({ setupCode: "WRONG-CODE" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "invalid_setup_code" });
    expect(await db().select().from(organization)).toHaveLength(0);
  });

  it("refuses a missing code", async () => {
    const res = await postSetup(await validBody({ setupCode: undefined }));
    expect(res.status).toBe(401);
  });

  it("explains invalid input per field", async () => {
    const res = await postSetup(await validBody({ admin: { name: "", email: "not-an-email", password: "short" } }));
    expect(res.status).toBe(400);
    const problem = (await res.json()) as { code: string; errors: { path: string }[] };
    expect(problem.code).toBe("invalid_request");
    expect(problem.errors.map((e) => e.path).sort()).toEqual(["admin.email", "admin.name", "admin.password"]);
  });

  it("only works once", async () => {
    expect((await postSetup(await validBody())).status).toBe(201);
    const again = await postSetup(await validBody({ admin: { name: "B", email: "b@example.org", password: "another-long-password" } }));
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "already_set_up" });
  });

  it("lets only one of two simultaneous requests win", async () => {
    const other = await validBody({ admin: { name: "B", email: "b@example.org", password: "another-long-password" } });
    const statuses = (await Promise.all([postSetup(await validBody()), postSetup(other)])).map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
    expect(await db().select().from(organization)).toHaveLength(1);
    expect(await db().select().from(user)).toHaveLength(1);
  });

  it("refuses an e-mail address that already has a login", async () => {
    await db().insert(user).values({ name: "Old", email: "an@deplanken.be" });
    const res = await postSetup(await validBody());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "email_taken" });
    // The transaction rolled back: no half-created organization.
    expect(await db().select().from(organization)).toHaveLength(0);
  });
});
