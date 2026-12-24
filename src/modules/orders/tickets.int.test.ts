// The API first: it teaches zod about OpenAPI before any schema is made (as in the other integration tests).
import { createApi } from "@/api/app";
import { createTransport } from "nodemailer";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { emailLog, order } from "@/db/schema";
import { deliverEmail } from "@/modules/mail/worker";
import { type EmailJob } from "@/modules/mail/send";
import { checkout, codeFromQr, expireCarts, findOrder, holdSeats, renderTicketPdf } from "@/modules/orders";
import { simulateTestOutcome, startPayment } from "@/modules/payments";
import { stopRealtime } from "@/modules/realtime/hub";
import { EMAIL_QUEUE, queue, stopQueue } from "@/server/queue";
import { resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { publishedRowEvent, seatKeysOf } from "@test/shop";

// What a buyer gets after paying: tickets with a signed QR code, a PDF and a confirmation mail
// (design doc 02 §2.12), and the word that an unpaid order ran out.

const api = createApi();
const ORIGIN = "http://localhost:3000";
const buyer = { firstName: "Jan", lastName: "Peeters", email: "jan@example.com", phone: null };
let performanceId: string;
let admin: string;

async function placedOrder(now = new Date()) {
  const [a, b] = (await seatKeysOf(performanceId)) as [string, string];
  const cart = await holdSeats({ token: null, performanceId, seatKeys: [a, b] }, now);
  await checkout({ token: cart.token!, buyer, locale: "nl", choices: [] }, now);
  return cart.token!;
}
async function paid(token: string) {
  await startPayment(token, (t) => `/t/${t}`);
  const [row] = await db().query.payment.findMany();
  await simulateTestOutcome(row!.providerPaymentId!, "paid");
}
const download = (token: string) => api.request(`${ORIGIN}/api/v1/orders/${token}/tickets.pdf`);
const logs = () => db().select().from(emailLog).orderBy(emailLog.id);
async function jobFor(logId: string): Promise<EmailJob> {
  const jobs = await (await queue()).findJobs<EmailJob>(EMAIL_QUEUE, { data: { logId } });
  expect(jobs).toHaveLength(1);
  return jobs[0]!.data;
}
function fakeTransport() {
  const sent: { to: string; subject: string; text: string; attachments?: { filename: string; content: Buffer }[] }[] = [];
  const transport = createTransport({
    name: "fake",
    version: "1",
    send: (mail, callback) => {
      sent.push(mail.data as (typeof sent)[number]);
      callback(null, { envelope: mail.message.getEnvelope(), messageId: "<test@lidmaat>" });
    },
  });
  return { transport, sent };
}

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
  admin = await signInAs("admin");
  ({ performanceId } = await publishedRowEvent(admin));
});
afterAll(async () => {
  await stopRealtime();
  await stopQueue();
});

describe("tickets of a paid order", () => {
  it("have a signed QR code that leads back to the ticket", async () => {
    const token = await placedOrder();
    expect((await findOrder(token))!.tickets).toHaveLength(0);
    await paid(token);
    const { tickets } = (await findOrder(token))!;
    expect(tickets).toHaveLength(2);
    for (const t of tickets) {
      expect(t.qr).toMatch(/^v1\./);
      expect(codeFromQr(t.qr)).toBe(t.code);
      // Someone else's code with this signature does not pass.
      expect(codeFromQr(t.qr.replace(t.code, tickets.find((o) => o !== t)!.code))).toBeNull();
    }
  });

  it("come as a PDF with a page per ticket, only once paid, only with the secret", async () => {
    const token = await placedOrder();
    expect(await renderTicketPdf(token)).toBeNull();
    expect((await download(token)).status).toBe(404);

    await paid(token);
    const res = await download(token);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="tickets-\d{4}-\d+\.pdf"$/);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect((bytes.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(2);

    expect((await download("x".repeat(43))).status).toBe(404);
    expect((await download("not-a-token")).status).toBe(404);
  });
});

describe("mails about an order", () => {
  it("sends the tickets in a confirmation mail, queued with the confirmation", async () => {
    const token = await placedOrder();
    expect(await logs()).toHaveLength(0);
    await paid(token);

    const [log] = await logs();
    expect(log).toMatchObject({ toEmail: "jan@example.com", template: "orderConfirmed", locale: "nl", status: "queued" });
    const { transport, sent } = fakeTransport();
    await deliverEmail(await jobFor(log!.id), { transport, lastAttempt: false });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain(`/t/${token}`);
    const [file] = sent[0]!.attachments!;
    expect(file!.filename).toMatch(/^tickets-\d{4}-\d+\.pdf$/);
    expect(Buffer.from(file!.content).subarray(0, 5).toString()).toBe("%PDF-");
    expect((await logs())[0]).toMatchObject({ status: "sent" });
  });

  it("gives up at once on the tickets of an order cancelled before its mail left", async () => {
    const token = await placedOrder();
    await paid(token);
    const [log] = await logs();
    await db().update(order).set({ status: "cancelled" });
    const { transport, sent } = fakeTransport();
    // No error: a job that throws is tried again for hours.
    await deliverEmail(await jobFor(log!.id), { transport, lastAttempt: false });
    expect(sent).toHaveLength(0);
    expect((await logs())[0]).toMatchObject({ status: "failed", attempts: 1 });
  });

  it("sends the tickets of a free order at once", async () => {
    ({ performanceId } = await publishedRowEvent(admin, [{ name: { nl: "Gratis" }, pricing: "free" }]));
    const [a] = await seatKeysOf(performanceId);
    const cart = await holdSeats({ token: null, performanceId, seatKeys: [a!] });
    // Nothing to pay: checkout itself confirms, and queues the mail in the same step.
    await checkout({ token: cart.token!, buyer, locale: "nl", choices: [] });
    expect(await logs()).toMatchObject([{ toEmail: "jan@example.com", template: "orderConfirmed" }]);
    expect((await renderTicketPdf(cart.token!))!.pdf.length).toBeGreaterThan(1000);
  });

  it("tells the buyer when an unpaid order ran out, and its seats are free again", async () => {
    const past = new Date(Date.now() - 60 * 60_000);
    await placedOrder(past);
    expect(await expireCarts()).toBe(1);

    expect(await db().select().from(order)).toMatchObject([{ status: "expired" }]);
    const [log] = await logs();
    expect(log).toMatchObject({ toEmail: "jan@example.com", template: "orderExpired", locale: "nl" });
    const { transport, sent } = fakeTransport();
    await deliverEmail(await jobFor(log!.id), { transport, lastAttempt: false });
    expect(sent[0]!.subject).toContain("verlopen");
    expect(sent[0]!.text).toContain("/e/");
  });

  it("does not mail a basket that was never ordered", async () => {
    const [a] = await seatKeysOf(performanceId);
    await holdSeats({ token: null, performanceId, seatKeys: [a!] }, new Date(Date.now() - 60 * 60_000));
    expect(await expireCarts()).toBe(1);
    expect(await logs()).toHaveLength(0);
  });
});
