import { describe, expect, it } from "vitest";
import { clientIp, contentSecurityPolicy, limitKey, networkOf, securityHeaders } from "./http";

describe("clientIp", () => {
  const headers = (xff?: string) => new Headers(xff ? { "x-forwarded-for": xff } : {});

  it("takes the rightmost address that is not a trusted proxy", () => {
    expect(clientIp(headers("6.6.6.6, 203.0.113.7, 172.18.0.2"), ["172.16.0.0/12"])).toBe("203.0.113.7");
    expect(clientIp(headers("2001:db8::1, fd00::2"), ["fd00::/8"])).toBe("2001:db8::1");
  });

  it("ignores X-Forwarded-For entirely when no proxy is trusted: the header is client-controlled", () => {
    expect(clientIp(headers("203.0.113.7"), [])).toBeUndefined();
    expect(clientIp(headers("6.6.6.6, 203.0.113.7"), [])).toBeUndefined();
  });

  it("is undefined without a header or when every hop is a proxy", () => {
    expect(clientIp(headers(), ["172.16.0.0/12"])).toBeUndefined();
    expect(clientIp(headers("172.18.0.2"), ["172.18.0.2"])).toBeUndefined();
  });
});

describe("networkOf", () => {
  it("leaves an IPv4 address as it is", () => {
    expect(networkOf("203.0.113.7")).toBe("203.0.113.7");
  });

  it("makes every address in a /64 one client", () => {
    const network = networkOf("2001:db8:1:2:aaaa:bbbb:cccc:dddd");
    expect(network).toBe("2001:db8:1:2::/64");
    expect(networkOf("2001:db8:1:2::1")).toBe(network);
    expect(networkOf("2001:0DB8:0001:0002:0:0:0:ffff")).toBe(network);
    expect(networkOf("2001:db8:1:3::1")).not.toBe(network);
  });

  it("reads the short forms", () => {
    expect(networkOf("::1")).toBe("0:0:0:0::/64");
    expect(networkOf("2001:db8::")).toBe("2001:db8:0:0::/64");
    expect(networkOf("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    // An IPv4 address in IPv6 notation stays itself.
    expect(networkOf("::ffff:203.0.113.7")).toBe("::ffff:203.0.113.7");
  });
});

describe("limitKey", () => {
  it("is the network of the client, or unknown", () => {
    const headers = (xff?: string) => new Headers(xff ? { "x-forwarded-for": xff } : {});
    expect(limitKey(headers("2001:db8:1:2::9, 172.18.0.2"), ["172.16.0.0/12"])).toBe("2001:db8:1:2::/64");
    expect(limitKey(headers("203.0.113.7, 172.18.0.2"), ["172.16.0.0/12"])).toBe("203.0.113.7");
    // No trusted proxy: the header is not read, every client shares one bucket.
    expect(limitKey(headers("203.0.113.7"), [])).toBe("unknown");
    expect(limitKey(headers(), ["172.16.0.0/12"])).toBe("unknown");
  });
});

describe("securityHeaders", () => {
  it("forbids framing and sniffing", () => {
    const headers = securityHeaders("http://localhost:3000");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
  });

  it("keeps other sites away from windows and responses, except for files made to be embedded", () => {
    expect(securityHeaders("http://localhost:3000")["Cross-Origin-Opener-Policy"]).toBe("same-origin");
    expect(securityHeaders("http://localhost:3000")["Cross-Origin-Resource-Policy"]).toBe("same-origin");
    expect(securityHeaders("http://localhost:3000", { embeddable: true })["Cross-Origin-Resource-Policy"]).toBe("cross-origin");
    expect(securityHeaders("http://localhost:3000")["Permissions-Policy"]).toContain("payment=()");
  });

  it("allows the camera for the ticket scanner, for our own origin only", () => {
    expect(securityHeaders("http://localhost:3000")["Permissions-Policy"]).toContain("camera=(self)");
  });

  it("only sends HSTS over https, and not for subdomains", () => {
    expect(securityHeaders("http://localhost:3000")).not.toHaveProperty("Strict-Transport-Security");
    expect(securityHeaders("https://tickets.example.org")["Strict-Transport-Security"]).toBe("max-age=31536000");
  });
});

const directives = (policy: string) => new Map(policy.split("; ").map((d) => [d.split(" ")[0], d] as const));

describe("contentSecurityPolicy", () => {
  it("shows the API's own error page as it was drawn, and lets it load nothing", () => {
    const policy = directives(contentSecurityPolicy({ https: true, dev: false }));
    expect(policy.get("style-src")).toBe("style-src 'unsafe-inline'");
    expect(policy.get("default-src")).toBe("default-src 'none'");
  });

  it("lets pages run only scripts with the nonce", () => {
    const policy = directives(contentSecurityPolicy({ nonce: "abc123", https: true, dev: false }));
    expect(policy.get("script-src")).toBe("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(policy.get("object-src")).toBe("object-src 'none'");
    expect(policy.get("frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(policy.get("base-uri")).toBe("base-uri 'self'");
    expect(policy.has("upgrade-insecure-requests")).toBe(true);
  });

  it("allows eval only in development, and no https upgrade over http", () => {
    const dev = directives(contentSecurityPolicy({ nonce: "n", https: false, dev: true }));
    expect(dev.get("script-src")).toContain("'unsafe-eval'");
    expect(dev.has("upgrade-insecure-requests")).toBe(false);
    expect(contentSecurityPolicy({ nonce: "n", https: false, dev: false })).not.toContain("unsafe-eval");
  });

  it("lets nothing load or run in responses that are no page", () => {
    expect(contentSecurityPolicy({ https: true, dev: false })).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
  });
});
