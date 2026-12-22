import { type OrderStatus } from "@/core/orders";
import { orderRoom } from "@/core/security/realtime-rooms";
import { type Tx } from "@/db";
import { publish } from "@/modules/realtime/hub";

/** What the buyer's order page hears (design doc 02 §2.5): the page reads the rest from the server. */
export type OrderLiveMessage = { status: OrderStatus };

/** Tells the buyer's open order page that the order changed, once this transaction commits. */
export async function announceOrder(tx: Tx, orderId: string, status: OrderStatus): Promise<void> {
  const message: OrderLiveMessage = { status };
  await publish(orderRoom(orderId), message, tx);
}
