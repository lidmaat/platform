import { beforeEach, expect, it } from "vitest";
import { createApi } from "@/api/app";
import { apiCall, json, resetDatabase, seedOrg, signInAs } from "@test/helpers";
import sitemap from "./sitemap";

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
});

it("lists the public events, not the unlisted, private or unpublished ones", async () => {
  const api = createApi();
  const cookie = await signInAs("admin");
  const call = (method: string, path: string, body: object) => apiCall(api, method, path, { cookie, body });
  const newEvent = async (title: string, visibility: string, publish = true) => {
    const { id } = await json<{ id: string }>(call("POST", "/events", { title: { nl: title } }));
    await call("POST", `/events/${id}/ticket-types`, { name: { nl: "Volwassene" }, pricing: "fixed", priceCents: 1250 });
    await call("POST", `/events/${id}/performances`, { startsAt: `${new Date().getFullYear() + 1}-03-14T20:00:00+01:00`, capacity: 5 });
    await call("PATCH", `/events/${id}`, { visibility });
    if (publish) await call("POST", `/events/${id}/status`, { status: "published" });
  };
  await newEvent("Peter Pan", "public");
  await newEvent("Verborgen", "unlisted");
  await newEvent("Geheim", "private");
  await newEvent("Concept", "public", false);

  expect((await sitemap()).map((e) => e.url)).toEqual(["http://localhost:3000/", "http://localhost:3000/e/peter-pan"]);
});
