import { and, eq } from "drizzle-orm";
import { DomainError } from "@/core/errors";
import { type NameCardDesign } from "@/core/name-cards";
import { db, one } from "@/db";
import { event, file } from "@/db/schema";
import { type Actor } from "@/core/audit";
import { recordAudit } from "@/modules/audit";
import { type FileView, toFileView } from "@/modules/files/view";
import { eventLabel } from "./events";
import { lockEvent } from "./locks";

// The name card design of an event (design doc 05 §7): kept on the event, used by every date of it.

export type NameCard = { design: NameCardDesign | null; background: FileView | null };

export async function getNameCard(eventId: string): Promise<NameCard | null> {
  const [found] = await db()
    .select({ design: event.nameCard, background: file })
    .from(event)
    .leftJoin(file, eq(file.id, event.nameCardFileId))
    .where(eq(event.id, eventId));
  if (!found) return null;
  return { design: found.design, background: found.background ? toFileView(found.background) : null };
}

/** Saves the design and its background (an uploaded `image`, or none). `design: null` removes the name cards. */
export async function saveNameCard(
  eventId: string,
  input: { design: NameCardDesign | null; backgroundFileId: string | null },
  actor: Actor,
): Promise<NameCard> {
  await db().transaction(async (tx) => {
    const current = await lockEvent(tx, eventId);
    const backgroundFileId = input.design ? input.backgroundFileId : null;
    if (backgroundFileId) {
      const [image] = await tx
        .select({ id: file.id })
        .from(file)
        .where(and(eq(file.id, backgroundFileId), eq(file.purpose, "image")));
      if (!image) throw new DomainError("image_invalid");
    }
    const updated = one(
      await tx.update(event).set({ nameCard: input.design, nameCardFileId: backgroundFileId }).where(eq(event.id, eventId)).returning(),
    );
    const changes = {
      ...(JSON.stringify(current.nameCard) !== JSON.stringify(updated.nameCard) && {
        design: { from: current.nameCard ? "set" : null, to: updated.nameCard ? "set" : null },
      }),
      ...(current.nameCardFileId !== updated.nameCardFileId && {
        background: { from: current.nameCardFileId, to: updated.nameCardFileId },
      }),
    };
    if (Object.keys(changes).length === 0) return;
    await recordAudit(tx, actor, {
      action: "event.name_card_update",
      entityType: "event",
      entityId: eventId,
      entityLabel: eventLabel(updated),
      changes,
    });
  });
  return (await getNameCard(eventId))!;
}
