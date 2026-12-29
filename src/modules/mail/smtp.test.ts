import { createTransport } from "nodemailer";
import { describe, expect, it } from "vitest";
import { mailSender, needsStartTls } from "./worker";

describe("needsStartTls", () => {
  it("requires STARTTLS for plain SMTP to another machine", () => {
    expect(needsStartTls("smtp://user:pass@smtp.example.org:587")).toBe(true);
    expect(needsStartTls("smtps://user:pass@smtp.example.org:465")).toBe(false);
    expect(needsStartTls("smtp://localhost:1025")).toBe(false);
    // A test mail catcher on a private network, when the installation says so.
    expect(needsStartTls("smtp://mailpit:1025", true)).toBe(false);
    expect(needsStartTls("smtp://mailpit:1025")).toBe(true);
    expect(needsStartTls("smtp://127.0.0.1:1025")).toBe(false);
  });
});

describe("mailSender", () => {
  const org = (name: string) => ({ name, displayName: {}, defaultLocale: "nl" as const });

  it("shows the organization's name with the address of MAIL_FROM", () => {
    const expected = { name: "De Planken", address: "tickets@example.org" };
    expect(mailSender("Lidmaat <tickets@example.org>", org("De Planken"), "nl")).toEqual(expected);
    expect(mailSender('"Lidmaat, tickets" <tickets@example.org>', org("De Planken"), "nl")).toEqual(expected);
    expect(mailSender("tickets@example.org", org("De Planken"), "nl")).toEqual(expected);
  });

  it("uses the display name in the language of the mail", () => {
    const named = { ...org("De Planken vzw"), displayName: { nl: "De Planken", en: "The Boards" } };
    expect(mailSender("tickets@example.org", named, "en")).toMatchObject({ name: "The Boards" });
  });

  it("is MAIL_FROM as it is before setup", () => {
    expect(mailSender("Lidmaat <tickets@example.org>", null, "nl")).toBe("Lidmaat <tickets@example.org>");
  });

  it("cannot change the address or add headers with a strange name", async () => {
    const name = 'Dans, "Zang" <evil@example.com>\r\nBcc: evil@example.com';
    const info = await createTransport({ streamTransport: true, buffer: true }).sendMail({
      from: mailSender("Lidmaat <tickets@example.org>", org(name), "nl"),
      to: "an@example.org",
      text: "x",
    });
    expect(info.envelope).toEqual({ from: "tickets@example.org", to: ["an@example.org"] });
    const headers = String(info.message).split("\r\n\r\n")[0]!;
    expect(headers).not.toMatch(/^Bcc:/im);
    expect(headers.replace(/\r\n\s+/g, " ")).toMatch(/^From: .*<tickets@example\.org>$/m);
  });
});
