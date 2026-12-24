import { createHash, randomBytes } from "node:crypto";
import { and, eq, gte, inArray } from "drizzle-orm";
import { LIVE_WINDOW_MS } from "@/core/events";
import { type OrderStatus } from "@/core/orders";
import { orderRoom } from "@/core/security/realtime-rooms";
import { type Tx } from "@/db";
import { event, performance, seat } from "@/db/schema";
import { publish } from "@/modules/realtime/hub";

// What the files of this module share: the secrets of orders and tickets, telling an open order page that its order
// changed, and the parts of a query on tickets that every list has.

// A basket's secret (design doc 05 §2: /t/<token>): 43 random characters; only its sha256 is stored.
export const newToken = (): string => randomBytes(32).toString("base64url");
export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** A ticket's code: unguessable, short enough for a QR code (the signed code for the QR comes with the PDF). */
export const newTicketCode = (): string => randomBytes(12).toString("base64url");

/** What the order's secret is sealed for (`order.access_token_sealed`, src/server/seal.ts). */
export const ORDER_TOKEN_PURPOSE = "order-token";

/** What the buyer's order page hears (design doc 02 §2.5): the page reads the rest from the server. */
type OrderLiveMessage = { status: OrderStatus };

/** Tells the buyer's open order page that the order changed, once this transaction commits. */
export async function announceOrder(tx: Tx, orderId: string, status: OrderStatus): Promise<void> {
  const message: OrderLiveMessage = { status };
  await publish(orderRoom(orderId), message, tx);
}

/** "Row F, seat 12" is built from these by the page; null for a place without a seat. */
export type SeatLabel = { groupKind: string; groupLabel: string; label: string } | null;

/** The columns `seatOf` reads, for a query that (left) joins `seat`. */
export const seatColumns = { groupKind: seat.groupKind, groupLabel: seat.groupLabel, label: seat.label };

export const seatOf = (s: { groupKind: string | null; groupLabel: string | null; label: string | null }): SeatLabel =>
  s.groupKind ? { groupKind: s.groupKind, groupLabel: s.groupLabel!, label: s.label! } : null;

export const fullName = (first: string | null, last: string | null): string => `${first ?? ""} ${last ?? ""}`.trim();

/** Performances of a running event that are still to come or on now: until six hours after the start. */
export const liveAround = (now: Date) =>
  and(
    inArray(event.status, ["published", "closed"]),
    eq(performance.status, "scheduled"),
    gte(performance.startsAt, new Date(now.getTime() - LIVE_WINDOW_MS)),
  );
