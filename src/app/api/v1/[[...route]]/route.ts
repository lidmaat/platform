import { createApi } from "@/api/app";

// All of /api/v1 is handled by the Hono app in src/api.
const api = createApi();
const handle = (req: Request) => api.fetch(req);

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE, handle as OPTIONS };
