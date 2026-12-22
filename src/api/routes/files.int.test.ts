import { existsSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { GET as media } from "@/app/media/[key]/[file]/route";
import { db } from "@/db";
import { file, organization } from "@/db/schema";
import { env } from "@/env";
import { cleanupUnusedFiles } from "@/modules/files";
import type { FileView } from "@/modules/files/view";
import { getPublicIcons, LIDMAAT_ICONS } from "@/modules/organization/request";
import { resetDatabase, seedOrg, signInAs } from "@test/helpers";
import { createApi } from "../app";

const api = createApi();
const ORIGIN = "http://localhost:3000";

const png = (width = 600, height = 200) =>
  sharp({ create: { width, height, channels: 4, background: "#0e5a66" } })
    .png()
    .toBuffer();

function upload(cookie: string | undefined, purpose: string, data: Buffer, name = "logo.png") {
  const form = new FormData();
  form.append("purpose", purpose);
  form.append("file", new File([new Uint8Array(data)], name));
  return api.request(`${ORIGIN}/api/v1/files`, {
    method: "POST",
    headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}) },
    body: form,
  });
}

function patchSettings(cookie: string, body: object) {
  return api.request(`${ORIGIN}/api/v1/settings`, {
    method: "PATCH",
    headers: { origin: ORIGIN, cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Calls the /media route handler like Next.js would. */
function getMedia(url: string, headers: Record<string, string> = {}) {
  const [, , key, name] = url.split("/");
  return media(new NextRequest(`${ORIGIN}${url}`, { headers }), { params: Promise.resolve({ key: key!, file: name! }) });
}

const folderOf = (view: FileView) => path.resolve(env().STORAGE_DIR, view.url.split("/")[2]!);

beforeEach(async () => {
  await resetDatabase();
  await seedOrg();
});

describe("POST /files", () => {
  it("needs a signed-in staff member with the right permission for the purpose", async () => {
    const data = await png();
    expect((await upload(undefined, "logo", data)).status).toBe(401);
    const board = await signInAs("board");
    expect(await (await upload(board, "logo", data)).json()).toMatchObject({ status: 403, code: "missing_permission" });
    expect((await upload(board, "image", data)).status).toBe(403);
  });

  it("stores a logo as WebP variants and serves them on /media", async () => {
    const res = await upload(await signInAs("admin"), "logo", await png(), "../../Our logo.png");
    expect(res.status).toBe(201);
    const view = (await res.json()) as FileView;
    expect(view).toMatchObject({ purpose: "logo", filename: "Our logo.png", width: 512, height: 171 });
    expect(view.variants.map((v) => v.width)).toEqual([128, 256, 512]);
    expect(view.url).toMatch(/^\/media\/[A-Za-z0-9_-]{22}\/512\.webp$/);
    // The id is for the API; the URL only has the random key.
    expect(view.url).not.toContain(view.id);

    const served = await getMedia(view.variants[0]!.url);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/webp");
    expect(served.headers.get("cache-control")).toContain("immutable");
    const meta = await sharp(Buffer.from(await served.arrayBuffer())).metadata();
    expect([meta.format, meta.width]).toEqual(["webp", 128]);

    const etag = served.headers.get("etag")!;
    expect((await getMedia(view.variants[0]!.url, { "if-none-match": etag })).status).toBe(304);
  });

  it("answers 404 on /media for anything that is not a stored variant", async () => {
    const view = (await (await upload(await signInAs("admin"), "logo", await png())).json()) as FileView;
    const key = view.url.split("/")[2];
    for (const url of [`/media/${key}/300.webp`, `/media/${key}/128.png`, `/media/aaaaaaaaaaaaaaaaaaaaaa/128.webp`, `/media/../128.webp`]) {
      expect((await getMedia(url)).status).toBe(404);
    }
  });

  it("refuses files that are not a supported image", async () => {
    const cookie = await signInAs("admin");
    const res = await upload(cookie, "logo", Buffer.from("<html><script>alert(1)</script></html>"), "logo.png");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "unsupported_file_type" });
    expect((await upload(cookie, "banner", await png())).status).toBe(400);
    expect(await db().select().from(file)).toHaveLength(0);
  });

  it("refuses files over 10 MB", async () => {
    const res = await upload(await signInAs("admin"), "image", Buffer.alloc(11 * 1024 * 1024));
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ code: "payload_too_large" });
  });

  it("asks who you are before reading a large body", async () => {
    // 8 MB without Content-Length (streamed) and with a session cookie that is not valid.
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled++ < 8) controller.enqueue(new Uint8Array(1024 * 1024));
        else controller.close();
      },
    });
    const res = await api.request(`${ORIGIN}/api/v1/files`, {
      method: "POST",
      headers: { origin: ORIGIN, cookie: "better-auth.session_token=forged", "content-type": "multipart/form-data; boundary=x" },
      body,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(401);
    expect(pulled).toBeLessThan(3);
  });

  it("keeps the 100 KB limit for JSON requests", async () => {
    const res = await patchSettings(await signInAs("admin"), { name: "x".repeat(200 * 1024) });
    expect(res.status).toBe(413);
  });
});

describe("logo in the settings", () => {
  it("attaches, shows and removes the logo", async () => {
    const cookie = await signInAs("admin");
    const view = (await (await upload(cookie, "logo", await png())).json()) as FileView;

    const saved = await patchSettings(cookie, { logoFileId: view.id });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ logo: { id: view.id, url: view.url } });

    const removed = await patchSettings(cookie, { logoFileId: null });
    expect(await removed.json()).toMatchObject({ logo: null });
  });

  it("only accepts a file uploaded as a logo", async () => {
    const cookie = await signInAs("admin");
    const image = (await (await upload(cookie, "image", await png())).json()) as FileView;
    for (const logoFileId of [image.id, "0195f0c4-0000-7000-8000-000000000000"]) {
      const res = await patchSettings(cookie, { logoFileId });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "invalid_request", errors: [{ path: "logoFileId" }] });
    }
  });
});

describe("tab icons", () => {
  it("are square PNGs, also served as PNG", async () => {
    const res = await upload(await signInAs("admin"), "icon", await png());
    const view = (await res.json()) as FileView;
    expect(view.variants.map((v) => v.width)).toEqual([32, 180, 192, 512]);
    expect(view.url).toMatch(/\/512\.png$/);
    const served = await getMedia(view.variants[0]!.url);
    expect(served.headers.get("content-type")).toBe("image/png");
    // Same key, wrong extension.
    expect((await getMedia(view.variants[0]!.url.replace(".png", ".webp"))).status).toBe(404);
  });

  it("only accept icons, and show up in the public page metadata", async () => {
    const cookie = await signInAs("admin");
    expect(await getPublicIcons()).toEqual(LIDMAAT_ICONS);

    const logo = (await (await upload(cookie, "logo", await png())).json()) as FileView;
    expect((await patchSettings(cookie, { iconFileId: logo.id })).status).toBe(400);

    const light = (await (await upload(cookie, "icon", await png())).json()) as FileView;
    const dark = (await (await upload(cookie, "icon", await png())).json()) as FileView;
    const saved = await patchSettings(cookie, { iconFileId: light.id, iconDarkFileId: dark.id });
    expect(await saved.json()).toMatchObject({ icon: { id: light.id }, iconDark: { id: dark.id } });

    const icons = (await getPublicIcons()) as { icon: { url: string; media?: string }[]; apple: { url: string }[] };
    expect(icons.icon).toEqual([
      expect.objectContaining({ url: light.variants[0]!.url, sizes: "32x32", type: "image/png" }),
      expect.objectContaining({ url: light.variants[2]!.url, sizes: "192x192" }),
      expect.objectContaining({ url: dark.variants[0]!.url, media: "(prefers-color-scheme: dark)" }),
      expect.objectContaining({ url: dark.variants[2]!.url, media: "(prefers-color-scheme: dark)" }),
    ]);
    expect(icons.icon[0]).not.toHaveProperty("media");
    expect(icons.apple).toEqual([{ url: light.variants[1]!.url, sizes: "180x180", type: "image/png" }]);
  });
});

describe("cleanupUnusedFiles", () => {
  it("removes day-old files nothing uses, with their stored variants", async () => {
    const cookie = await signInAs("admin");
    const used = (await (await upload(cookie, "logo", await png())).json()) as FileView;
    const unused = (await (await upload(cookie, "logo", await png())).json()) as FileView;
    const recent = (await (await upload(cookie, "logo", await png())).json()) as FileView;
    const icon = (await (await upload(cookie, "icon", await png())).json()) as FileView;
    await patchSettings(cookie, { logoFileId: used.id, iconDarkFileId: icon.id });
    await db()
      .update(file)
      .set({ createdAt: sql`now() - interval '25 hours'` })
      .where(sql`${file.id} in (${used.id}, ${unused.id}, ${icon.id})`);

    expect(await cleanupUnusedFiles()).toBe(1);
    const left = (await db().select({ id: file.id }).from(file)).map((r) => r.id).sort();
    expect(left).toEqual([used.id, recent.id, icon.id].sort());
    expect(existsSync(folderOf(unused))).toBe(false);
    expect(existsSync(folderOf(used))).toBe(true);
    expect((await getMedia(unused.url)).status).toBe(404);
  });

  it("cannot delete a file in use, even if picked before it got attached", async () => {
    const cookie = await signInAs("admin");
    const view = (await (await upload(cookie, "logo", await png())).json()) as FileView;
    await db()
      .update(file)
      .set({ createdAt: sql`now() - interval '25 hours'` })
      .where(eq(file.id, view.id));
    // The cleanup checks the error code; a file attached after the candidates were picked stays.
    await db().update(organization).set({ logoFileId: view.id });
    await expect(db().delete(file).where(eq(file.id, view.id))).rejects.toMatchObject({ cause: { code: "23503" } });
  });
});
