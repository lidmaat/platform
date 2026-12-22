import { createHash, randomBytes } from "node:crypto";

// A basket's secret (design doc 05 §2: /t/<token>): 43 random characters; only its sha256 is stored.
export const newToken = (): string => randomBytes(32).toString("base64url");
export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");
export { TOKEN_PATTERN } from "@/core/orders";

/** A ticket's code: unguessable, short enough for a QR code (the signed code for the QR comes with the PDF). */
export const newTicketCode = (): string => randomBytes(12).toString("base64url");

/** What the order's secret is sealed for (`order.access_token_sealed`, src/server/seal.ts). */
export const ORDER_TOKEN_PURPOSE = "order-token";
