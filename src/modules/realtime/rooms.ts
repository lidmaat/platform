import { and, eq } from "drizzle-orm";
import { loadStaffSession } from "@/modules/auth";
import {
  adminRoom,
  adminRoomRefusal,
  canFollowPerformance,
  orderRoom,
  parseRoom,
  performanceRoom,
  type RoomViewer,
} from "@/core/security/realtime-rooms";
import { db } from "@/db";
import { event, order, performance } from "@/db/schema";
import { env } from "@/env";
import { hashToken } from "@/modules/orders/shared";

/**
 * The internal room behind a public room name, when the request may follow it (rules in
 * src/core/security/realtime-rooms.ts). A room that does not exist, or that is not open to this
 * visitor, is "not_found": a buyer cannot tell a draft from nothing. `bySession`: open only because of who is
 * signed in (an admin room, a draft's seat map), so an open stream asks again now and then (src/api/routes/realtime.ts).
 */
export async function resolveRoom(
  name: string,
  headers: Headers,
): Promise<{ room: string; bySession: boolean } | { refused: "not_found" | "not_signed_in" | "forbidden" }> {
  const parsed = parseRoom(name);
  if (!parsed) return { refused: "not_found" };
  // Only loaded when a rule needs it: most streams are buyers on a public seat map.
  const viewer = async (): Promise<RoomViewer> => {
    const session = await loadStaffSession(headers);
    return session && { role: session.role };
  };

  switch (parsed.kind) {
    case "demo":
      return env().NODE_ENV === "production" ? { refused: "not_found" } : { room: "demo", bySession: false };
    case "admin": {
      const refused = adminRoomRefusal(parsed.topic, await viewer());
      return refused ? { refused } : { room: adminRoom(parsed.topic), bySession: true };
    }
    case "order": {
      // Whoever has the secret may follow it; a basket (no order yet) is no room.
      const [row] = await db()
        .select({ id: order.id, status: order.status })
        .from(order)
        .where(eq(order.accessTokenHash, hashToken(parsed.token)));
      return row && row.status !== "cart" ? { room: orderRoom(row.id), bySession: false } : { refused: "not_found" };
    }
    case "performance": {
      const [row] = await db()
        .select({ id: performance.id, eventStatus: event.status, visibility: event.visibility, performanceStatus: performance.status })
        .from(performance)
        .innerJoin(event, eq(event.id, performance.eventId))
        .where(and(eq(event.slug, parsed.eventSlug), eq(performance.slug, parsed.performanceSlug)));
      if (!row) return { refused: "not_found" };
      // Staff only matter when buyers may not: no session lookup for a public seat map.
      if (canFollowPerformance(row, null)) return { room: performanceRoom(row.id), bySession: false };
      return canFollowPerformance(row, await viewer()) ? { room: performanceRoom(row.id), bySession: true } : { refused: "not_found" };
    }
  }
}
