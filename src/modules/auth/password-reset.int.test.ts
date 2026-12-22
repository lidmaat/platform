import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { emailLog, organization, session, staff, staffInvite, user, verification } from "@/db/schema";
import { type EmailJob, openEmailData } from "@/modules/mail/send";
import { EMAIL_QUEUE, queue } from "@/server/queue";
import { PASSWORD, resetDatabase, seedOrg, stopQueueWhenDone, roleIdOf } from "@test/helpers";
import { auth } from "./index";
import { isResetTokenValid } from "./index";
import { createStaffAccount } from "@/modules/staff";

const NEW_PASSWORD = "another-long-password";

const post = (path: string, body: object, headers: Record<string, string> = {}) =>
  auth().handler(
    new Request(`http://localhost:3000/api/auth${path}`, {
      method: "POST",
      headers: { origin: "http://localhost:3000", "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );

const signIn = (email: string, password: string) => post("/sign-in/email", { email, password });

// Each test its own address: the per-address limit lives in the module for the whole file.
let n = 0;
async function account() {
  const email = `staff${++n}@test.lidmaat`;
  await createStaffAccount({ email, name: "An Peeters", password: PASSWORD, roleId: await roleIdOf("admin") });
  return email;
}

const mailsTo = (email: string) => db().select().from(emailLog).where(eq(emailLog.toEmail, email));

/** The reset mail is queued after the response (same timing for unknown addresses): wait for it. */
async function waitForMails(email: string, count: number) {
  return vi.waitFor(async () => {
    const mails = await mailsTo(email);
    expect(mails).toHaveLength(count);
    return mails;
  });
}

/** Requests a reset and returns the token from the queued mail. */
async function requestToken(email: string): Promise<string> {
  const before = (await mailsTo(email)).length;
  expect((await post("/request-password-reset", { email })).status).toBe(200);
  const [log] = (await waitForMails(email, before + 1)).filter((m) => m.template === "passwordReset").slice(-1);
  const job = await vi.waitFor(async () => {
    const [found] = await (await queue()).findJobs<EmailJob>(EMAIL_QUEUE, { data: { logId: log!.id } });
    expect(found).toBeDefined();
    return found;
  });
  return (openEmailData(job!.data) as { token: string }).token;
}

beforeEach(async () => {
  await resetDatabase();
  await seedOrg({ defaultLocale: "nl" });
});
stopQueueWhenDone();

describe("request a password reset", () => {
  it("answers the same for an unknown address, without a mail", async () => {
    const res = await post("/request-password-reset", { email: "nobody@test.lidmaat" });
    expect(res.status).toBe(200);
    expect(await db().select().from(emailLog)).toHaveLength(0);
  });

  it("queues a reset mail with a working token, stored hashed", async () => {
    const email = await account();
    const token = await requestToken(email);

    expect(await mailsTo(email)).toMatchObject([{ template: "passwordReset", locale: "nl", status: "queued" }]);
    expect(await isResetTokenValid(token)).toBe(true);
    expect(await isResetTokenValid("not-a-token")).toBe(false);
    const rows = await db().select().from(verification);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.identifier).not.toContain(token);
    // Nor readable in the queue: pg-boss keeps the job for a day.
    const jobs = await db().execute<{ data: string }>(sql`select data::text as data from pgboss.job where name = ${EMAIL_QUEUE}`);
    expect(jobs.rows).toHaveLength(1);
    expect(jobs.rows[0]!.data).not.toContain(token);
  });

  it("writes in the language the user browses in", async () => {
    await db()
      .update(organization)
      .set({ enabledLocales: ["nl", "en"] });
    const email = await account();
    await post("/request-password-reset", { email }, { cookie: "NEXT_LOCALE=en" });
    expect((await waitForMails(email, 1))[0]!.locale).toBe("en");
  });

  it("still mails when the language cookie is malformed", async () => {
    const email = await account();
    await post("/request-password-reset", { email }, { cookie: "NEXT_LOCALE=%E0%A4%A" });
    expect((await waitForMails(email, 1))[0]!.locale).toBe("nl");
  });

  it("sends at most 3 mails per address per hour from one client", async () => {
    const email = await account();
    const from = (ip: string) => post("/request-password-reset", { email }, { "x-forwarded-for": ip });
    for (let i = 0; i < 5; i++) expect((await from("203.0.113.7")).status).toBe(200);
    await waitForMails(email, 3);
    // Someone else asking a hundred times does not use up the owner's own requests.
    await from("198.51.100.1");
    await waitForMails(email, 4);
  });

  it("sends at most 10 mails per address per hour in total", async () => {
    const email = await account();
    for (let i = 0; i < 12; i++) await post("/request-password-reset", { email }, { "x-forwarded-for": `203.0.113.${i}` });
    await waitForMails(email, 10);
    await new Promise((r) => setTimeout(r, 100));
    expect(await mailsTo(email)).toHaveLength(10);
  });

  it("sends nothing to a login without access, unless it was invited again", async () => {
    const email = await account();
    const { id: userId } = (await db().select({ id: user.id }).from(user).where(eq(user.email, email)))[0]!;
    await db().delete(staff).where(eq(staff.userId, userId));
    expect((await post("/request-password-reset", { email })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(await mailsTo(email)).toHaveLength(0);

    await db()
      .insert(staffInvite)
      .values({ email, roleId: await roleIdOf("scanner"), tokenHash: "x", expiresAt: new Date(Date.now() + 60_000) });
    await post("/request-password-reset", { email });
    await waitForMails(email, 1);
  });

  it("treats an expired link as invalid", async () => {
    const email = await account();
    const token = await requestToken(email);
    await db()
      .update(verification)
      .set({ expiresAt: new Date(Date.now() - 1000) });
    expect(await isResetTokenValid(token)).toBe(false);
    expect((await post("/reset-password", { token, newPassword: NEW_PASSWORD })).status).toBe(400);
  });
});

describe("reset the password", () => {
  it("sets the new password, signs out everywhere and mails the owner", async () => {
    const email = await account();
    expect((await signIn(email, PASSWORD)).status).toBe(200);
    expect(await db().select().from(session)).toHaveLength(1);

    const token = await requestToken(email);
    expect((await post("/reset-password", { token, newPassword: NEW_PASSWORD })).status).toBe(200);

    expect(await db().select().from(session)).toHaveLength(0);
    expect((await signIn(email, PASSWORD)).status).toBe(401);
    expect((await signIn(email, NEW_PASSWORD)).status).toBe(200);
    expect((await mailsTo(email)).map((m) => m.template).sort()).toEqual(["passwordChanged", "passwordReset"]);
  });

  it("works only once", async () => {
    const email = await account();
    const token = await requestToken(email);
    expect((await post("/reset-password", { token, newPassword: NEW_PASSWORD })).status).toBe(200);
    expect((await post("/reset-password", { token, newPassword: "yet-another-password" })).status).toBe(400);
    expect(await isResetTokenValid(token)).toBe(false);
  });

  it("rejects a too short password and keeps the link usable", async () => {
    const email = await account();
    const token = await requestToken(email);
    expect((await post("/reset-password", { token, newPassword: "short" })).status).toBe(400);
    expect(await isResetTokenValid(token)).toBe(true);
  });
});
