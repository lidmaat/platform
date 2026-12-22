import type { EventStatus, EventVisibility, PerformanceStatus } from "@/core/events";
import { TOKEN_PATTERN } from "@/core/orders";
import { can, type Permission, type StaffRole } from "./permissions";
import { MAX_SLUG_LENGTH, SLUG } from "@/core/text";

// Who may follow which live updates (design doc 02 §2.5).
//
// A browser asks for a room by its public name; the server checks access and follows the
// internal room that writers publish to. Public names hold slugs, never ids (design doc 02 §2.20):
//   performance:<event-slug>/<performance-slug>  → performance:<id>   seat map, no personal data
//   admin:<topic>                                → admin:<topic>      staff with a permission
//   order:<token>                                → order:<id>         the buyer's secret link, status only
//   demo                                         → demo               /test, not in production

/** Topics of the admin rooms and the permission each needs. */
const ADMIN_ROOMS = {
  orders: "orders.view",
} as const satisfies Record<string, Permission>;
export type AdminTopic = keyof typeof ADMIN_ROOMS;

export type RoomName =
  | { kind: "demo" }
  | { kind: "performance"; eventSlug: string; performanceSlug: string }
  | { kind: "admin"; topic: AdminTopic }
  | { kind: "order"; token: string };

const isSlug = (s: string) => s.length <= MAX_SLUG_LENGTH && SLUG.test(s);

/** The public room name a browser asked for, or null when it is no room at all. */
export function parseRoom(name: string): RoomName | null {
  if (name === "demo") return { kind: "demo" };
  const [prefix, rest] = [name.slice(0, name.indexOf(":")), name.slice(name.indexOf(":") + 1)];
  if (prefix === "performance") {
    const [eventSlug, performanceSlug, ...more] = rest.split("/");
    if (more.length || !eventSlug || !performanceSlug || !isSlug(eventSlug) || !isSlug(performanceSlug)) return null;
    return { kind: "performance", eventSlug, performanceSlug };
  }
  if (prefix === "order") return TOKEN_PATTERN.test(rest) ? { kind: "order", token: rest } : null;
  if (prefix === "admin" && Object.hasOwn(ADMIN_ROOMS, rest)) return { kind: "admin", topic: rest as AdminTopic };
  return null;
}

/** The internal room writers publish seat changes of a performance to. */
export const performanceRoom = (performanceId: string) => `performance:${performanceId}`;
/** The internal room an order's status changes are published to: by id, so the secret is never in a message. */
export const orderRoom = (orderId: string) => `order:${orderId}`;
/** The internal room of an admin topic. */
export const adminRoom = (topic: AdminTopic) => `admin:${topic}`;

/** A signed-in staff member, as far as access goes. */
export type RoomViewer = { role: StaffRole | null } | null;

/** Staff that may act in the admin: they have a role. */
const activeRole = (viewer: RoomViewer): StaffRole | null => viewer?.role ?? null;

/**
 * Whether the seat map of a performance may be followed. Buyers: as long as they can buy,
 * so a published event that is not private, and a performance that is not cancelled. Staff
 * who manage events or see the live seating overview (`orders.view`): always, drafts too.
 */
export function canFollowPerformance(
  performance: { eventStatus: EventStatus; visibility: EventVisibility; performanceStatus: PerformanceStatus },
  viewer: RoomViewer,
): boolean {
  const role = activeRole(viewer);
  if (role && (can(role, "events.manage") || can(role, "orders.view"))) return true;
  return performance.eventStatus === "published" && performance.visibility !== "private" && performance.performanceStatus !== "cancelled";
}

/** Why an admin room is refused, or null when it may be followed. */
export function adminRoomRefusal(topic: AdminTopic, viewer: RoomViewer): "not_signed_in" | "forbidden" | null {
  if (!viewer) return "not_signed_in";
  const role = activeRole(viewer);
  return role && can(role, ADMIN_ROOMS[topic]) ? null : "forbidden";
}
