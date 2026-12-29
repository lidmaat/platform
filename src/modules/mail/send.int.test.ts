// The API first: it teaches zod about OpenAPI before any schema is made (as in the other integration tests).
import "@/api/app";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { apiCall, resetDatabase, seedOrg, signInAs, stopQueueWhenDone } from "@test/helpers";
import { db } from "@/db";
import { emailLog, organization } from "@/db/schema";
import { EMAIL_QUEUE, emailQueueOptions, queue } from "@/server/queue";
import { createTransport } from "nodemailer";
import { type EmailJob, openEmailData, queueEmail, sealEmailData } from "./send";
import { deliverEmail } from "./worker";
import { createApi } from "@/api/app";
import { STAFF_LIMITS } from "@/api/middleware";

describe("send", () => {
  beforeEach(resetDatabase);
  stopQueueWhenDone();

  const mail = (to: string) => ({ to, template: "test" as const, locale: "nl" as const, data: { name: "An" } });
  const jobsFor = async (logId: string) => (await queue()).findJobs<EmailJob>(EMAIL_QUEUE, { data: { logId } });

  describe("queueEmail in a transaction", () => {
    it("queues the mail when the transaction commits, with the queue's retry settings", async () => {
      const logId = await db().transaction((tx) => queueEmail(mail("a@example.org"), tx));
      const [job] = await jobsFor(logId);
      expect(openEmailData(job!.data)).toEqual({ name: "An" });
      expect(job!.retryLimit).toBe(emailQueueOptions.retryLimit);
      const [log] = await db().select().from(emailLog).where(eq(emailLog.id, logId));
      expect(log).toMatchObject({ toEmail: "a@example.org", status: "queued" });
    });

    it("leaves neither a log entry nor a job when the transaction rolls back", async () => {
      let logId = "";
      await db()
        .transaction(async (tx) => {
          logId = await queueEmail(mail("b@example.org"), tx);
          // Not committed yet: other connections (the worker) do not see the job.
          expect(await jobsFor(logId)).toHaveLength(0);
          tx.rollback();
        })
        .catch((err: unknown) => {
          if (!(err instanceof TransactionRollbackError)) throw err;
        });
      expect(logId).not.toBe("");
      expect(await jobsFor(logId)).toHaveLength(0);
      expect(await db().select().from(emailLog)).toHaveLength(0);
    });
  });
});

describe("mail route", () => {
  const api = createApi();
  const postTestMail = (cookie?: string, body?: object) => apiCall(api, "POST", "/mail/test", { cookie, body });

  type SentMail = { from: unknown; replyTo?: string; to: string; subject: string; html: string; text: string };

  /** A nodemailer transport that keeps messages in memory, or fails like a broken SMTP server. */
  function fakeTransport(fail: boolean | string = false) {
    const sent: SentMail[] = [];
    const transport = createTransport({
      name: "fake",
      version: "1",
      send: (mail, callback) => {
        if (fail) return callback(new Error(fail === true ? "SMTP down" : fail), undefined);
        sent.push(mail.data as SentMail);
        callback(null, { envelope: mail.message.getEnvelope(), messageId: "<test@lidmaat>" });
      },
    });
    return { transport, sent };
  }

  /** The job pg-boss holds for an email_log row. */
  async function jobFor(logId: string): Promise<EmailJob> {
    const jobs = await (await queue()).findJobs<EmailJob>(EMAIL_QUEUE, { data: { logId } });
    expect(jobs).toHaveLength(1);
    return jobs[0]!.data;
  }

  const logRow = async (id: string) => (await db().select().from(emailLog).where(eq(emailLog.id, id)))[0];

  beforeEach(async () => {
    await resetDatabase();
    await seedOrg({ defaultLocale: "en" });
  });
  stopQueueWhenDone();

  describe("POST /mail/test", () => {
    it("needs a signed-in admin", async () => {
      expect((await postTestMail()).status).toBe(401);
      const res = await postTestMail(await signInAs("board"));
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "missing_permission" });
    });

    it("queues a test mail to the admin in the organization's language", async () => {
      const res = await postTestMail(await signInAs("admin"));
      expect(res.status).toBe(202);
      const { id } = (await res.json()) as { id: string };

      expect(await logRow(id)).toMatchObject({
        toEmail: "admin@test.lidmaat",
        template: "test",
        locale: "en",
        status: "queued",
        attempts: 0,
      });
      const job = await jobFor(id);
      expect(job.logId).toBe(id);
      expect(openEmailData(job)).toEqual({ name: "Test admin" });
    });

    it("sends at most a few test mails per person per hour", async () => {
      const admin = await signInAs("admin");
      for (let i = 0; i < STAFF_LIMITS.testMail.limit; i++) expect((await postTestMail(admin)).status).toBe(202);
      const refused = await postTestMail(admin);
      expect(refused.status).toBe(429);
      expect(await refused.json()).toMatchObject({ code: "too_many_requests" });
    });

    it("uses the language from the body", async () => {
      const res = await postTestMail(await signInAs("admin"), { locale: "nl" });
      const { id } = (await res.json()) as { id: string };
      expect((await logRow(id))!.locale).toBe("nl");
    });

    it("rejects an unknown language", async () => {
      const res = await postTestMail(await signInAs("admin"), { locale: "fr" });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "invalid_request" });
    });
  });

  describe("deliverEmail (worker)", () => {
    async function queuedTestMail(): Promise<{ id: string; job: EmailJob }> {
      const { id } = (await (await postTestMail(await signInAs("admin"))).json()) as { id: string };
      return { id, job: await jobFor(id) };
    }

    it("sends the mail and marks it sent", async () => {
      const { id, job } = await queuedTestMail();
      const { transport, sent } = fakeTransport();

      await deliverEmail(job, { transport, lastAttempt: false });

      const row = await logRow(id);
      expect(row).toMatchObject({ status: "sent", attempts: 1, error: null, providerMessageId: "<test@lidmaat>" });
      expect(row!.sentAt).toBeInstanceOf(Date);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ to: "admin@test.lidmaat", subject: "Test email from De Planken" });
      expect(sent[0]!.text).toContain("Hello Test admin,");
      expect(sent[0]!.html).toContain('<html lang="en">');
    });

    it("comes from the organization, and replies go to its contact address", async () => {
      const { job } = await queuedTestMail();
      await db().update(organization).set({ contactEmail: "info@deplanken.be" });
      const { transport, sent } = fakeTransport();
      await deliverEmail(job, { transport, lastAttempt: false });
      expect(sent[0]).toMatchObject({ from: { name: "De Planken", address: "noreply@localhost" }, replyTo: "info@deplanken.be" });
    });

    it("has no reply address without a contact address", async () => {
      const { job } = await queuedTestMail();
      const { transport, sent } = fakeTransport();
      await deliverEmail(job, { transport, lastAttempt: false });
      expect(sent[0]!.replyTo).toBeUndefined();
    });

    it("does not send twice when a job is delivered again", async () => {
      const { id, job } = await queuedTestMail();
      const first = fakeTransport();
      const second = fakeTransport();
      await deliverEmail(job, { transport: first.transport, lastAttempt: false });
      await deliverEmail(job, { transport: second.transport, lastAttempt: false });
      expect(second.sent).toHaveLength(0);
      expect(await logRow(id)).toMatchObject({ status: "sent", attempts: 1 });
    });

    it("does not send again a mail that went out but could not be logged as sent", async () => {
      const { id, job } = await queuedTestMail();
      await db().update(emailLog).set({ status: "sent_unlogged" }).where(eq(emailLog.id, id));
      const { transport, sent } = fakeTransport();
      await deliverEmail(job, { transport, lastAttempt: false });
      expect(sent).toHaveLength(0);
      expect(await logRow(id)).toMatchObject({ status: "sent_unlogged" });
    });

    it("keeps the mail queued after a failure, and marks it failed on the last attempt", async () => {
      const { id, job } = await queuedTestMail();
      const { transport } = fakeTransport(true);

      await expect(deliverEmail(job, { transport, lastAttempt: false })).rejects.toThrow("SMTP down");
      expect(await logRow(id)).toMatchObject({ status: "queued", attempts: 1, error: "Error: SMTP down" });

      await expect(deliverEmail(job, { transport, lastAttempt: true })).rejects.toThrow("SMTP down");
      expect(await logRow(id)).toMatchObject({ status: "failed", attempts: 2 });
    });

    it("stores at most 2000 characters of the error", async () => {
      const { id, job } = await queuedTestMail();
      const { transport } = fakeTransport("x".repeat(100_000));
      await expect(deliverEmail(job, { transport, lastAttempt: false })).rejects.toThrow();
      expect((await logRow(id))!.error).toHaveLength(2000);
    });

    it("fails at once, without sending, when the job does not fit its template", async () => {
      const { id, job } = await queuedTestMail();
      // What a job queued by an older version of the template could hold.
      const stale = { ...job, sealed: sealEmailData({ firstName: "An" }) };
      const { transport, sent } = fakeTransport();

      await deliverEmail(stale, { transport, lastAttempt: false });

      expect(sent).toHaveLength(0);
      const row = await logRow(id);
      expect(row).toMatchObject({ status: "failed", attempts: 1 });
      expect(row!.error).toMatch(/^invalid job: /);
    });
  });

  describe("queueEmail", () => {
    it("refuses data that does not fit the template before anything is queued", async () => {
      await expect(queueEmail({ to: "a@example.org", template: "test", locale: "nl", data: { name: "" } })).rejects.toThrow();
      expect(await db().select().from(emailLog)).toHaveLength(0);
    });
  });
});
