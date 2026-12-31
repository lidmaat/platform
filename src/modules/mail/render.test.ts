import { describe, expect, it } from "vitest";
import { contrastRatio } from "@/core/organization";
import { mailBrand } from "./components";
import { htmlToText, renderEmail } from "./render";

const options = { organizationName: "De Planken", appUrl: "https://tickets.deplanken.be" };

describe("renderEmail", () => {
  it("renders the test mail in Dutch", async () => {
    const mail = await renderEmail("test", { name: "An" }, { ...options, locale: "nl" });
    expect(mail.subject).toBe("Testmail van De Planken");
    expect(mail.html).toMatch(/^<!DOCTYPE html><html lang="nl">/);
    expect(mail.html).toContain("Hallo An,");
    expect(mail.html).toContain('href="https://tickets.deplanken.be/dashboard"');
  });

  it("renders the test mail in English", async () => {
    const mail = await renderEmail("test", { name: "An" }, { ...options, locale: "en" });
    expect(mail.subject).toBe("Test email from De Planken");
    expect(mail.html).toContain('lang="en"');
    expect(mail.text).toContain("Go to the admin: https://tickets.deplanken.be/dashboard");
  });

  it("escapes names and organization names", async () => {
    const mail = await renderEmail("test", { name: "<script>x</script>" }, { ...options, organizationName: "A & <B>", locale: "nl" });
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;");
    expect(mail.html).toContain("A &amp; &lt;B&gt;");
    expect(mail.text).toContain("Hallo <script>x</script>,");
  });

  it("uses Lidmaat's Petrol without a colour of the organization's own", async () => {
    const mail = await renderEmail("test", { name: "An" }, { ...options, locale: "nl" });
    expect(mail.html).toContain("background-color:#0e5a66");
    expect(mail.html).toContain("color:#0a414a");
  });

  it("uses the organization's colour for the button and its name, as on its buyer pages", async () => {
    const mail = await renderEmail("test", { name: "An" }, { ...options, locale: "nl", brandColor: "#7c3aed" });
    const { brand, brandDark } = mailBrand("#7c3aed");
    expect(mail.html).toContain(`background-color:${brand}`);
    expect(mail.html).toContain(`color:${brandDark}`);
    expect(mail.html).not.toContain("#0e5a66");
  });

  it("darkens a light colour until the button's white text reads well (WCAG AA)", () => {
    const { brand } = mailBrand("#ffd800");
    expect(brand).not.toBe("#ffd800");
    expect(contrastRatio(brand, "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("has a plain-text version without markup or the hidden preview", async () => {
    const { text } = await renderEmail("test", { name: "An" }, { ...options, locale: "nl" });
    expect(text).toBe(
      [
        "De Planken",
        "Het werkt!",
        "Hallo An,",
        "Dit is een testmail van De Planken. Komt hij aan, dan is het versturen van mails goed ingesteld.",
        "Naar het beheer: https://tickets.deplanken.be/dashboard",
        "Je krijgt deze mail van De Planken, verstuurd met Lidmaat.",
      ].join("\n\n"),
    );
  });
});

describe("password mails", () => {
  it("links the reset mail to our reset page", async () => {
    const mail = await renderEmail("passwordReset", { name: "An", token: "abc123", minutes: 60 }, { ...options, locale: "nl" });
    expect(mail.subject).toBe("Nieuw wachtwoord voor De Planken");
    expect(mail.text).toContain("Nieuw wachtwoord kiezen: https://tickets.deplanken.be/dashboard/auth/reset-password/abc123");
    expect(mail.text).toContain("De link werkt 60 minuten");
  });

  it("points the changed mail to forgot password", async () => {
    const mail = await renderEmail("passwordChanged", { name: "An" }, { ...options, locale: "en" });
    expect(mail.subject).toBe("Your password for De Planken has changed");
    expect(mail.text).toContain("Choose a new password: https://tickets.deplanken.be/dashboard/auth/forgot-password");
  });
});

describe("staff invite", () => {
  it("names the inviter and the role in the mail language", async () => {
    const data = { inviterName: "An", role: { nl: "Kassa", en: "Box office" }, token: "tok", days: 7 };
    const nl = await renderEmail("staffInvite", data, { ...options, locale: "nl" });
    expect(nl.text).toContain("An nodigt je uit voor het ticketbeheer van De Planken, met de rol Kassa.");
    expect(nl.text).toContain("Uitnodiging aanvaarden: https://tickets.deplanken.be/dashboard/auth/invite/tok");
    const en = await renderEmail("staffInvite", data, { ...options, locale: "en" });
    expect(en.text).toContain("with the role Box office.");
  });
});

describe("the invitation to reply", () => {
  const order = { firstName: "An", number: "A-1" };
  const moved = {
    eventTitle: "Peter Pan",
    performanceId: "01a2cd11-fb57-7228-a37f-61ce2503f501",
    was: { when: "zaterdag 14 maart 2027 om 20:00", venue: "Oude zaal" },
    now: { when: "zondag 15 maart 2027 om 15:00" },
  };
  type Options = Parameters<typeof renderEmail>[2];
  const mails: [string, (o: Options) => ReturnType<typeof renderEmail>][] = [
    ["an expired order", (o) => renderEmail("orderExpired", { ...order, eventSlug: "peter-pan" }, o)],
    ["a cancelled order", (o) => renderEmail("orderCancelled", order, o)],
    ["a refund", (o) => renderEmail("orderCancelled", { ...order, refundCents: 500 }, o)],
    ["a refund on its way", (o) => renderEmail("orderCancelled", { ...order, refundCents: 500, refundSoon: true }, o)],
    ["a moved date", (o) => renderEmail("performanceMoved", { ...order, ...moved }, o)],
    ["cancelled tickets", (o) => renderEmail("ticketsCancelled", { ...order, count: 1 }, o)],
  ];

  it.each(mails)("is in the mail about %s only when someone reads the replies", async (_, render) => {
    for (const [locale, invitation] of [
      ["nl", /antwoord .*op deze mail/i],
      ["en", /reply to this mail/i],
    ] as const) {
      expect((await render({ ...options, locale, canReply: true })).text).toMatch(invitation);
      expect((await render({ ...options, locale })).text).not.toMatch(invitation);
    }
  });

  it("names the organization to someone who did pay, when a reply reaches nobody", async () => {
    const { text } = await renderEmail("orderExpired", { ...order, eventSlug: "peter-pan" }, { ...options, locale: "en" });
    expect(text).toContain("Did you pay? Contact De Planken");
  });
});

describe("htmlToText", () => {
  it("keeps link targets and decodes entities", async () => {
    expect(htmlToText('<p>See <a href="https://x.be/a?b=1&amp;c=2">our site</a> &amp; more</p>')).toBe(
      "See our site (https://x.be/a?b=1&c=2) & more",
    );
  });

  it("does not repeat a link whose text is the URL", async () => {
    expect(htmlToText('<p><a href="https://x.be">https://x.be</a></p>')).toBe("https://x.be");
  });
});
