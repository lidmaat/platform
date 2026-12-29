import { BlockList, isIP } from "node:net";

// The client IP for rate limits and the audit log (design doc 02 §2.1). Production runs behind a
// reverse proxy that writes X-Forwarded-For with the address it was reached from: Caddy
// replaces what the client sent, nginx appends to it. Better Auth reads it the same way
// (src/modules/auth/index.ts). The app's own port must not be reachable from outside. Without
// the header (development), Next.js fills in the socket address.

/**
 * The client IP of a request: the rightmost X-Forwarded-For address that is not one of our
 * proxies (TRUSTED_PROXIES). Undefined when unknown (tests, or no proxies configured): with no
 * trusted proxy the header is client-controlled, so it is ignored entirely and every caller
 * falls back to the socket address or the shared "unknown" bucket — never to a value the client
 * picked.
 */
export function clientIp(headers: Headers, trustedProxies: string[]): string | undefined {
  if (trustedProxies.length === 0) return undefined;
  const chain = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const proxies = proxyList(trustedProxies);
  for (let i = chain.length - 1; i >= 0; i--) {
    const hop = chain[i];
    if (hop !== undefined && !isProxy(proxies, hop)) return hop;
  }
  return undefined;
}

/**
 * What a rate limit counts as one client: the address itself, but for IPv6 the /64 network,
 * since one subscriber holds billions of addresses in it and could dodge a per-address limit.
 */
export function networkOf(ip: string): string {
  if (isIP(ip) !== 6 || ip.includes(".")) return ip;
  const [head = "", tail] = ip.split("%")[0]!.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const rest = tail ? tail.split(":") : [];
    while (groups.length + rest.length < 8) groups.push("0");
    groups.push(...rest);
  }
  return `${groups
    .slice(0, 4)
    .map((g) => parseInt(g, 16).toString(16))
    .join(":")}::/64`;
}

/** The client to count in a rate limit or a limit on open streams: see networkOf. */
export function limitKey(headers: Headers, trustedProxies: string[]): string {
  const ip = clientIp(headers, trustedProxies);
  return ip ? networkOf(ip) : "unknown";
}

function proxyList(ranges: string[]): BlockList {
  const list = new BlockList();
  for (const range of ranges) {
    const [address = "", bits] = range.split("/");
    const type = isIP(address) === 6 ? "ipv6" : "ipv4";
    if (bits === undefined) list.addAddress(address, type);
    else list.addSubnet(address, Number(bits), type);
  }
  return list;
}

function isProxy(list: BlockList, address: string): boolean {
  const version = isIP(address);
  return version !== 0 && list.check(address, version === 6 ? "ipv6" : "ipv4");
}

// Headers on every response, set by src/proxy.ts so they follow the runtime APP_URL.

/**
 * `embeddable`: for files other sites and mail clients load (src/app/media): without it
 * Cross-Origin-Resource-Policy keeps every other origin from loading the response.
 */
export function securityHeaders(appUrl: string, options: { embeddable?: boolean } = {}): Record<string, string> {
  return {
    // No framing of the admin by other sites (clickjacking); CSP frame-ancestors too.
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    // Nothing the app does needs these, except the camera: the ticket scanner (/dashboard/tickets/scan) reads QR
    // codes with it, for our own origin only. On every page, because the policy of the document that was
    // loaded first stays when the app navigates to the scanner.
    "Permissions-Policy": "camera=(self), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), browsing-topics=()",
    // Other sites get no window handle on ours (tab-nabbing, cross-window leaks).
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": options.embeddable ? "cross-origin" : "same-origin",
    // Not includeSubDomains: an organization may run on a subdomain of a domain it shares with
    // others, and one HSTS line would then bind sites that are not its own.
    ...(isHttps(appUrl) ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
  };
}

export const isHttps = (appUrl: string) => new URL(appUrl).protocol === "https:";

/**
 * Content-Security-Policy.
 *
 * Pages: scripts only with this request's nonce, which Next.js reads from the request
 * header and puts on its own scripts; 'strict-dynamic' lets those load the rest. Everything
 * else from our own origin. Styles allow inline: React `style={…}` props (seat map, editors)
 * are attributes, which a nonce cannot cover, and injected CSS cannot run code.
 *
 * Anything else (API, /media): nothing may load or run at all.
 */
export function contentSecurityPolicy(options: { nonce?: string; https: boolean; dev: boolean }): string {
  // Styles for the one page the API makes itself (src/api/file-error-page.ts).
  if (!options.nonce) return "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
  return [
    "default-src 'self'",
    // Development: React rebuilds server error stacks in the browser with eval.
    `script-src 'self' 'nonce-${options.nonce}' 'strict-dynamic'${options.dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // blob: and data: for previews while cropping or uploading an image.
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(options.https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}
