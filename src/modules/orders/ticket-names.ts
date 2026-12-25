import { and, eq, isNull } from "drizzle-orm";
import type { Actor } from "@/core/audit";
import { DomainError } from "@/core/errors";
import { db } from "@/db";
import { order, orderLine, ticket } from "@/db/schema";
import { recordAudit } from "@/modules/audit";
import { findOrder } from "./view";

// Changing whose ticket it is, after the order. The QR code stays the same: the name says who may use it.

/** By the buyer, with the order's secret: only when the ticket type allows it, until the ticket is scanned or its entry begins. */
export async function renameOwnTicket(token: string, code: string, name: string, now = new Date()): Promise<void> {
  const found = await findOrder(token, now);
  if (!found) throw new DomainError("order_not_found");
  if (!found.tickets.find((t) => t.code === code)?.canRename) throw new DomainError("ticket_not_renameable");
  // Scanned or cancelled in this very moment: then it stays as it is.
  const done = await db()
    .update(ticket)
    .set({ attendeeName: name })
    .where(and(eq(ticket.code, code), eq(ticket.status, "valid"), isNull(ticket.firstCheckedInAt)))
    .returning({ id: ticket.id });
  if (done.length === 0) throw new DomainError("ticket_not_renameable");
}

/** By staff: any valid ticket. The audit log says that it was changed, not the names. */
export async function renameTicket(ticketId: string, name: string, actor: Actor): Promise<void> {
  await db().transaction(async (tx) => {
    const [row] = await tx
      .update(ticket)
      .set({ attendeeName: name })
      .where(and(eq(ticket.id, ticketId), eq(ticket.status, "valid")))
      .returning({ lineId: ticket.orderLineId });
    if (!row) throw new DomainError("ticket_not_renameable");
    const [of] = await tx
      .select({ id: order.id, number: order.number })
      .from(orderLine)
      .innerJoin(order, eq(order.id, orderLine.orderId))
      .where(eq(orderLine.id, row.lineId));
    await recordAudit(tx, actor, { action: "order.ticket_rename", entityType: "order", entityId: of!.id, entityLabel: of!.number });
  });
}
