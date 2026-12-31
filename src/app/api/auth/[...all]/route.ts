import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/modules/auth";
import { withRetryAfter } from "@/api/retry-after";

// Better Auth sends its own 429 on too many sign-in attempts, with a non-standard X-Retry-After; mirror it
// to the standard Retry-After so clients and tools back off (src/api/retry-after.ts).
const handler = async (req: Request) => withRetryAfter(await auth().handler(req));

export const { GET, POST } = toNextJsHandler(handler);
