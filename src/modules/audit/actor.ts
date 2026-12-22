import { isIP } from "node:net";
import type { Actor } from "@/core/audit";
import { env } from "@/env";
import { clientIp } from "@/server/http";

// Who is making a request, for the audit trail.

/** The client IP of a request, or null when unknown or not a valid address. */
export function requestIp(headers: Headers | undefined): string | null {
  if (!headers) return null;
  const ip = clientIp(headers, env().TRUSTED_PROXIES);
  return ip && isIP(ip) ? ip : null;
}

export function userActor(user: { id: string; name: string }, headers: Headers | undefined): Actor {
  return { type: "user", userId: user.id, name: user.name, ip: requestIp(headers) };
}
