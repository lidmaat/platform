import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bancontactPay, forgetBancontactKeys, mapStatus } from "./bancontact-pay";

// Bancontact Pay against a pretend Bancontact: no network, the keys are made here.

const ctx = { mode: "test", config: { apiKey: "key-123" } } as const;
const fetchMock = vi.fn<typeof fetch>();
const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  forgetBancontactKeys();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("mapStatus", () => {
  it("turns what Bancontact says into what we know, and never invents money", () => {
    expect(mapStatus("SUCCEEDED")).toBe("paid");
    expect(["FAILED", "AUTHORIZATION_FAILED"].map(mapStatus)).toEqual(["failed", "failed"]);
    expect(["CANCELLED", "VOIDED"].map(mapStatus)).toEqual(["cancelled", "cancelled"]);
    expect(mapStatus("EXPIRED")).toBe("expired");
    expect(["PENDING", "IDENTIFIED", "AUTHORIZED", "PENDING_MERCHANT_ACKNOWLEDGEMENT", "SOMETHING_NEW"].map(mapStatus)).toEqual([
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
  });
});

describe("createPayment", () => {
  it("creates a payment in the preprod environment with the API key and keeps the links", async () => {
    fetchMock.mockReturnValueOnce(
      reply(
        {
          paymentId: "pay-1",
          status: "PENDING",
          expiresAt: "2027-03-14T19:15:00.000Z",
          _links: {
            deeplink: { href: "https://app/pay/pay-1" },
            qrcode: { href: "https://qr/pay-1.png" },
            checkout: { href: "https://checkout/pay-1" },
          },
        },
        201,
      ),
    );
    const created = await bancontactPay.createPayment(ctx, {
      paymentId: "p",
      amountCents: 2500,
      description: "2027-000123 <script>",
      locale: "nl",
      returnUrl: "https://tickets.example/t/abc",
      callbackUrl: "https://tickets.example/api/v1/webhooks/bancontact_pay",
      now: new Date(),
    });
    expect(created).toEqual({
      providerPaymentId: "pay-1",
      checkoutUrl: "https://checkout/pay-1",
      qrPayload: "https://app/pay/pay-1",
      expiresAt: new Date("2027-03-14T19:15:00.000Z"),
      data: { qrcode: "https://qr/pay-1.png" },
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://merchant.api.preprod.bancontact.net/v3/payments");
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer key-123");
    // Cents, euro, a bank-safe description, and where to call back.
    expect(JSON.parse(init!.body as string)).toEqual({
      amount: 2500,
      currency: "EUR",
      description: "2027-000123 script",
      reference: "2027-000123 script",
      returnUrl: "https://tickets.example/t/abc",
      callbackUrl: "https://tickets.example/api/v1/webhooks/bancontact_pay",
    });
  });

  it("uses the app link to pay when there is no checkout page, and talks to production when live", async () => {
    fetchMock.mockReturnValueOnce(
      reply({ paymentId: "pay-2", expiresAt: "2027-03-14T19:15:00Z", _links: { deeplink: { href: "https://app/pay/pay-2" } } }, 201),
    );
    const created = await bancontactPay.createPayment(
      { mode: "live", config: { apiKey: "k" } },
      { paymentId: "p", amountCents: 100, description: "x", locale: "nl", returnUrl: "", callbackUrl: null, now: new Date() },
    );
    expect(created.checkoutUrl).toBe("https://app/pay/pay-2");
    expect(fetchMock.mock.calls[0]![0]).toBe("https://merchant.api.bancontact.net/v3/payments");
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).not.toHaveProperty("callbackUrl");
  });

  it("leaves out a return address Bancontact refuses: not https, or localhost", async () => {
    const input = { paymentId: "p", amountCents: 100, description: "x", locale: "nl", callbackUrl: null, now: new Date() } as const;
    for (const returnUrl of ["http://localhost:3000/t/abc", "https://localhost:3000/t/abc", "http://tickets.example/t/abc"]) {
      fetchMock.mockReturnValueOnce(
        reply({ paymentId: "pay-3", expiresAt: "2027-03-14T19:15:00Z", _links: { deeplink: { href: "https://app/pay/pay-3" } } }, 201),
      );
      await bancontactPay.createPayment(ctx, { ...input, returnUrl });
      expect(JSON.parse(fetchMock.mock.lastCall![1]!.body as string)).not.toHaveProperty("returnUrl");
    }
  });

  it("explains a web page as an answer: turned away before the API, as with a callback on localhost", async () => {
    const input = {
      paymentId: "p",
      amountCents: 100,
      description: "x",
      locale: "nl",
      returnUrl: "",
      callbackUrl: "http://localhost:3000/x",
      now: new Date(),
    } as const;
    fetchMock.mockReturnValueOnce(
      Promise.resolve(new Response("<html><title>403 Forbidden</title></html>", { status: 403, headers: { "content-type": "text/html" } })),
    );
    await expect(bancontactPay.createPayment(ctx, input)).rejects.toThrow(/public https address/);
  });

  it("fails loudly when Bancontact refuses or answers nonsense", async () => {
    const input = {
      paymentId: "p",
      amountCents: 100,
      description: "x",
      locale: "nl",
      returnUrl: "",
      callbackUrl: null,
      now: new Date(),
    } as const;
    fetchMock.mockReturnValueOnce(reply({ code: "UNAUTHORIZED", message: "no" }, 401));
    await expect(bancontactPay.createPayment(ctx, input)).rejects.toThrow(/401/);
    fetchMock.mockReturnValueOnce(reply({ hello: "world" }, 201));
    await expect(bancontactPay.createPayment(ctx, input)).rejects.toThrow();
  });
});

describe("getStatus", () => {
  it("asks Bancontact for the payment: its status, and the amount to check against ours", async () => {
    fetchMock.mockReturnValueOnce(reply({ paymentId: "pay-1", status: "SUCCEEDED", amount: 2500, currency: "EUR" }));
    expect(await bancontactPay.getStatus(ctx, { providerPaymentId: "pay-1", data: {} })).toEqual({
      state: "paid",
      amountCents: 2500,
      currency: "EUR",
    });
    expect(fetchMock.mock.calls[0]![0]).toBe("https://merchant.api.preprod.bancontact.net/v3/payments/pay-1");
  });
});

describe("handleCallback", () => {
  // Bancontact's own signing, made here: a detached ES256 JWS over `header.body`.
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "key-1", use: "sig", alg: "ES256" };
  const b64 = (value: string | Buffer) => Buffer.from(value).toString("base64url");
  const claims = (extra: Record<string, unknown> = {}) => ({
    typ: "jose+json",
    alg: "ES256",
    kid: "key-1",
    "https://payconiq.com/sub": "profile",
    "https://payconiq.com/iss": "Bancontact",
    "https://payconiq.com/iat": "2027-03-14T19:00:00.000Z",
    "https://payconiq.com/jti": "jti-1",
    "https://payconiq.com/path": "/api/v1/webhooks/bancontact_pay",
    crit: [
      "https://payconiq.com/iss",
      "https://payconiq.com/iat",
      "https://payconiq.com/jti",
      "https://payconiq.com/path",
      "https://payconiq.com/sub",
    ],
    ...extra,
  });
  const callback = (body: string, header: object = claims(), signWith = privateKey, tamper?: string) => {
    const h = b64(JSON.stringify(header));
    const signature = sign("sha256", Buffer.from(`${h}.${b64(body)}`), { key: signWith, dsaEncoding: "ieee-p1363" });
    return new Request("https://tickets.example/api/v1/webhooks/bancontact_pay", {
      method: "POST",
      headers: { signature: `${h}..${b64(signature)}`, "content-type": "application/json" },
      body: tamper ?? body,
    });
  };
  const body = JSON.stringify({ paymentId: "pay-1", status: "SUCCEEDED", amount: 2500, currency: "EUR" });
  const keysAre = (...list: object[]) => fetchMock.mockImplementation(() => reply({ keys: list }));

  it("accepts a genuine callback and gives the payment and the message id", async () => {
    keysAre(jwk);
    const event = await bancontactPay.handleCallback(ctx, callback(body));
    expect(event).toMatchObject({ externalEventId: "jti-1", providerPaymentId: "pay-1", payload: { status: "SUCCEEDED" } });
    expect(fetchMock.mock.calls[0]![0]).toBe("https://jwks.preprod.bancontact.net/");
    // The keys are kept: the second callback needs no new request.
    await bancontactPay.handleCallback(ctx, callback(body));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a body that was changed, a signature from another key and a signature that is not detached", async () => {
    keysAre(jwk);
    await expect(bancontactPay.handleCallback(ctx, callback(body, claims(), privateKey, body.replace("2500", "1")))).rejects.toThrow(
      "signature does not match",
    );
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
    await expect(bancontactPay.handleCallback(ctx, callback(body, claims(), other.privateKey))).rejects.toThrow("signature does not match");
    const plain = new Request("https://x/", { method: "POST", headers: { signature: "a.b.c" }, body });
    await expect(bancontactPay.handleCallback(ctx, plain)).rejects.toThrow("no detached signature");
    await expect(bancontactPay.handleCallback(ctx, new Request("https://x/", { method: "POST", body }))).rejects.toThrow(
      "no detached signature",
    );
  });

  it("refuses a header that is not ES256, has no jti, or lacks what it calls critical", async () => {
    keysAre(jwk);
    await expect(bancontactPay.handleCallback(ctx, callback(body, claims({ alg: "HS256" })))).rejects.toThrow("not ES256");
    await expect(bancontactPay.handleCallback(ctx, callback(body, claims({ "https://payconiq.com/jti": undefined })))).rejects.toThrow();
    await expect(bancontactPay.handleCallback(ctx, callback(body, claims({ crit: ["https://payconiq.com/nope"] })))).rejects.toThrow(
      "critical claims missing",
    );
  });

  it("looks for a key it does not know once, then not again within a minute", async () => {
    keysAre(jwk);
    await expect(bancontactPay.handleCallback(ctx, callback(body, claims({ kid: "key-2" })))).rejects.toThrow("unknown kid");
    await expect(bancontactPay.handleCallback(ctx, callback(body, claims({ kid: "key-3" })))).rejects.toThrow("unknown kid");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a callback about nothing", async () => {
    keysAre(jwk);
    await expect(bancontactPay.handleCallback(ctx, callback(JSON.stringify({ status: "SUCCEEDED" })))).rejects.toThrow();
  });
});

describe("checkConfig", () => {
  it("wants an API key, in either mode", () => {
    expect(bancontactPay.checkConfig("test", {})).toEqual({ setting: "apiKey", reason: "missing" });
    expect(bancontactPay.checkConfig("live", { apiKey: "  " })).toEqual({ setting: "apiKey", reason: "missing" });
    expect(bancontactPay.checkConfig("test", { apiKey: "k" })).toBeNull();
    expect(bancontactPay.checkConfig("live", { apiKey: "k" })).toBeNull();
  });
});
