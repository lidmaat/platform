import { OpenAPIHono, z } from "@hono/zod-openapi";
import { DomainError } from "@/core/errors";
import {
  COLOR,
  NAME_CARD_ALIGNS,
  NAME_CARD_FIELDS,
  NAME_CARD_FONTS,
  NAME_CARD_LIMITS,
  NAME_CARD_PER,
  NAME_STYLES,
} from "@/core/name-cards";
import { getNameCard, saveNameCard } from "@/modules/events";
import { FileSchema, IdParams, actorOf, defineRoute, orNull } from "../kit";
import { type StaffEnv } from "../middleware";

// The name card design of an event (design doc 05 §7). Printing them for a date: GET /performances/{id}/name-cards.pdf.

const fraction = z.number().min(0).max(1);

const FieldSchema = z
  .object({
    kind: z.enum(NAME_CARD_FIELDS),
    show: z.boolean(),
    x: fraction.openapi({ description: "Left of the text box, as a fraction of the card's width." }),
    y: fraction.openapi({ description: "Top of the text box, as a fraction of the card's height." }),
    width: z
      .number()
      .min(0.05)
      .max(1)
      .openapi({ description: "Width of the text box, as a fraction of the card; a longer text gets smaller." }),
    size: z.number().min(NAME_CARD_LIMITS.minSize).max(NAME_CARD_LIMITS.maxSize).openapi({ description: "Font size in points." }),
    color: z.string().toLowerCase().regex(COLOR).openapi({ example: "#ffffff" }),
    font: z.enum(NAME_CARD_FONTS),
    bold: z.boolean(),
    align: z.enum(NAME_CARD_ALIGNS),
  })
  .refine((f) => f.x + f.width <= 1.0001, { message: "The text box runs off the card", path: ["width"] })
  .openapi("NameCardField");

const DesignSchema = z
  .object({
    widthMm: z.number().min(NAME_CARD_LIMITS.minMm).max(NAME_CARD_LIMITS.maxWidthMm),
    heightMm: z.number().min(NAME_CARD_LIMITS.minMm).max(NAME_CARD_LIMITS.maxHeightMm),
    per: z.enum(NAME_CARD_PER).openapi({ description: "A card per ticket, or one per order with all its seats." }),
    nameStyle: z.enum(NAME_STYLES).openapi({ description: "`last_initial`: Janssens J.; `full`: Jan Janssens; `first`: Jan." }),
    gapMm: z.number().min(0).max(NAME_CARD_LIMITS.maxGapMm),
    cutMarks: z.boolean(),
    fields: z
      .array(FieldSchema)
      .length(NAME_CARD_FIELDS.length)
      .refine((fields) => NAME_CARD_FIELDS.every((kind, i) => fields[i]?.kind === kind), "One field of each kind, in the order name, seat"),
  })
  .openapi("NameCardDesign");

const NameCardSchema = z
  .object({
    design: orNull(DesignSchema).openapi({ description: "Null: the event has no name cards." }),
    background: orNull(FileSchema),
  })
  .openapi("NameCard");

const getRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "get",
  path: "/events/{id}/name-card",
  summary: "The name card design of an event",
  params: IdParams,
  ok: [200, "The design", NameCardSchema],
  errors: ["event_not_found"],
});

const putRoute = defineRoute({
  perm: "events.manage",
  tag: "Events",
  method: "put",
  path: "/events/{id}/name-card",
  summary: "Save the name card design of an event",
  description: "`backgroundFileId`: an upload with purpose `image` (POST /files), or null for a white card. `design: null` removes it.",
  params: IdParams,
  body: z.object({ design: orNull(DesignSchema), backgroundFileId: orNull(z.uuid()) }),
  ok: [200, "Saved", NameCardSchema],
  errors: ["invalid_request", "event_not_found", "image_invalid"],
});

export const nameCardRoutes = new OpenAPIHono<StaffEnv>()
  .openapi(getRoute, async (c) => {
    const found = await getNameCard(c.req.valid("param").id);
    if (!found) throw new DomainError("event_not_found");
    return c.json(found, 200);
  })
  .openapi(putRoute, async (c) => c.json(await saveNameCard(c.req.valid("param").id, c.req.valid("json"), actorOf(c)), 200));
