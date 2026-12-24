import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import sharp from "sharp";
import { and, eq, lt, sql } from "drizzle-orm";
import { cleanFilename, type CropArea, type FilePurpose, MAX_INPUT_PIXELS, newStorageKey, outputFormat, variantPath } from "@/core/files";
import { db, FOREIGN_KEY_VIOLATION, one, pgError } from "@/db";
import { event, file, organization } from "@/db/schema";
import { env } from "@/env";
import { processState } from "@/server/process-state";
import { logger } from "@/server/logger";
import { mimeTypeOf, processImage } from "./images";
import { type FileView, toFileView } from "./view";

export { InvalidCropError, UnsupportedImageError } from "./images";
export { type FileView, toFileView } from "./view";

// Uploaded files (design doc 02 §2.21, design doc 03 §file). Uploading only stores the file; a
// feature attaches it by saving its id (e.g. organization.logo_file_id). Files nothing
// refers to are removed by cleanupUnusedFiles(), once they are a day old.

type FileRow = typeof file.$inferSelect;

/** Converts and stores an uploaded image. Throws UnsupportedImageError for anything else. */
export async function uploadImage(input: {
  data: Buffer;
  filename: string;
  purpose: FilePurpose;
  userId: string | null;
  /** Keep only this part (fractions of the upright image). */
  crop?: CropArea;
}): Promise<FileView> {
  const image = await processImage(input.data, input.purpose, input.crop);
  const key = newStorageKey();
  const largest = image.variants.at(-1)!;
  try {
    const format = outputFormat(input.purpose);
    for (const variant of image.variants) await storage().put(variantPath(key, variant.width, format), variant.data);
    const row = one(
      await db()
        .insert(file)
        .values({
          storageKey: key,
          purpose: input.purpose,
          filename: cleanFilename(input.filename),
          originalMimeType: mimeTypeOf(image.format),
          originalSizeBytes: input.data.length,
          sha256: createHash("sha256").update(input.data).digest("hex"),
          width: largest.width,
          height: largest.height,
          widths: [...new Set(image.variants.map((v) => v.width))],
          createdByUserId: input.userId,
        })
        .returning(),
    );
    return toFileView(row);
  } catch (err) {
    await storage()
      .removeFolder(key)
      .catch(() => {});
    throw err;
  }
}

/** A public file by its storage key, for /media; null if it does not exist (anymore). */
export async function findPublicFile(key: string): Promise<FileRow | null> {
  const [row] = await db()
    .select()
    .from(file)
    .where(and(eq(file.storageKey, key), eq(file.visibility, "public")))
    .limit(1);
  return row ?? null;
}

/** A file by id, only if it was uploaded for this purpose. */
export async function findFileFor(id: string, purpose: FilePurpose): Promise<FileRow | null> {
  const [row] = await db()
    .select()
    .from(file)
    .where(and(eq(file.id, id), eq(file.purpose, purpose)))
    .limit(1);
  return row ?? null;
}

/**
 * Every place a file can be used. A new feature that stores a file id adds its column here,
 * or its files get deleted by the cleanup.
 */
const usedFileIds = () => sql`
  select unnest(array[${organization.logoFileId}, ${organization.iconFileId}, ${organization.iconDarkFileId}]) from ${organization}
  union all select ${event.imageFileId} from ${event}
  union all select ${event.nameCardFileId} from ${event}
  union all select unnest(${event.descriptionFileIds}) from ${event}`;

/** Unused files older than this are removed. Gives an upload time to be attached. */
const UNUSED_FILE_GRACE_HOURS = 24;

/** Removes files nothing refers to. Returns how many were removed. */
export async function cleanupUnusedFiles(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - UNUSED_FILE_GRACE_HOURS * 3600_000);
  const unused = sql`not exists (select 1 from (${usedFileIds()}) as used(id) where used.id = ${file.id})`;
  const candidates = await db()
    .select({ id: file.id, storageKey: file.storageKey })
    .from(file)
    .where(and(lt(file.createdAt, cutoff), unused));

  let removed = 0;
  for (const candidate of candidates) {
    try {
      // Attached in the meantime: the foreign keys stop this, and `unused` for a description's images, which have none.
      const deleted = await db()
        .delete(file)
        .where(and(eq(file.id, candidate.id), unused))
        .returning({ id: file.id });
      if (deleted.length === 0) continue;
    } catch (err) {
      if (pgError(err)?.code === FOREIGN_KEY_VIOLATION) continue;
      throw err;
    }
    // After the row: a leftover folder is harmless, a row without its files is not.
    await storage()
      .removeFolder(candidate.storageKey)
      .catch((err: unknown) => logger.warn({ err, key: candidate.storageKey }, "could not remove file from storage"));
    removed++;
  }
  if (removed > 0) logger.info({ removed }, "removed unused files");
  return removed;
}

// Where the files live (design doc 02 §2.21). Paths are always built by src/core/files.ts
// (`<key>/<width>.webp`), never from user input directly.
//
// Only a local folder for now. An S3-compatible store (Hetzner, Backblaze, MinIO, ...)
// would be a second implementation of this interface, chosen with an environment variable.

export interface Storage {
  put(filePath: string, data: Buffer): Promise<void>;
  /** The file as a web stream, or null if it does not exist. */
  get(filePath: string): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  /** Removes a folder (one file's variants) with everything in it. Missing is fine. */
  removeFolder(folder: string): Promise<void>;
}

class LocalStorage implements Storage {
  constructor(private readonly root: string) {}

  private resolve(relative: string): string {
    const full = path.resolve(this.root, relative);
    // Defense in depth: callers already pass checked keys.
    if (!full.startsWith(path.resolve(this.root) + path.sep)) throw new Error("path outside storage");
    return full;
  }

  async put(filePath: string, data: Buffer): Promise<void> {
    const full = this.resolve(filePath);
    await mkdir(path.dirname(full), { recursive: true });
    // Write next to it, then rename: a reader never sees half a file.
    const temp = `${full}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temp, data, { flag: "wx" });
      await rename(temp, full);
    } catch (err) {
      await rm(temp, { force: true });
      throw err;
    }
  }

  async get(filePath: string) {
    const full = this.resolve(filePath);
    try {
      const info = await stat(full);
      if (!info.isFile()) return null;
      return { body: Readable.toWeb(createReadStream(full)) as ReadableStream<Uint8Array>, size: info.size };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  async removeFolder(folder: string): Promise<void> {
    await rm(this.resolve(folder), { recursive: true, force: true });
  }
}

const state = processState("storage", () => ({ storage: undefined as Storage | undefined }));

/**
 * At startup: the storage folder exists and can be written to, or the process stops with a
 * message that says which folder, instead of failing at the first upload.
 */
export async function checkStorage(): Promise<void> {
  const dir = path.resolve(env().STORAGE_DIR);
  const probe = path.join(dir, `.write-test-${randomBytes(4).toString("hex")}`);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(probe, "");
    await rm(probe);
  } catch (err) {
    throw new Error(
      `STORAGE_DIR (${dir}) cannot be created or written to: ${err instanceof Error ? err.message : String(err)}. In Docker, the volume must be writable by the app's user.`,
      { cause: err },
    );
  }
}

export function storage(): Storage {
  state.storage ??= new LocalStorage(path.resolve(env().STORAGE_DIR));
  return state.storage;
}

/**
 * An uploaded image cut to `width` × `height` px (cover, from the middle) as JPEG, for a PDF: react-pdf reads no
 * WebP. Made from the largest stored version. Null when the file or its stored version is gone.
 */
export async function imageForPdf(id: string, size: { width: number; height: number }): Promise<Buffer | null> {
  const [row] = await db().select().from(file).where(eq(file.id, id)).limit(1);
  if (!row) return null;
  const width = Math.max(...row.widths);
  const stored = await storage().get(variantPath(row.storageKey, width, outputFormat(row.purpose)));
  if (!stored) return null;
  const data = Buffer.from(await new Response(stored.body).arrayBuffer());
  return sharp(data, { limitInputPixels: MAX_INPUT_PIXELS })
    .resize(Math.max(1, Math.round(size.width)), Math.max(1, Math.round(size.height)), { fit: "cover", position: "centre" })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 88 })
    .toBuffer();
}
