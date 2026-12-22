import type { Permission } from "./security/permissions";

// Uploaded files (design doc 03 §file). Images are stored as WebP in a few fixed widths (icons:
// square PNG); the public URL uses a random key, never the id (design doc 02 §2.20).

export const FILE_PURPOSES = ["logo", "image", "icon"] as const;
export type FilePurpose = (typeof FILE_PURPOSES)[number];

/** Who may upload a file for this purpose. */
export const UPLOAD_PERMISSION: Record<FilePurpose, Permission> = {
  logo: "settings.manage",
  image: "events.manage",
  icon: "settings.manage",
};

/**
 * Widths (px) every image is resized to, never wider than the original. Icons (browser
 * tab, home screen) always get every size, as squares.
 */
const WIDTHS: Record<FilePurpose, readonly number[]> = {
  logo: [128, 256, 512],
  image: [480, 960, 1600, 2400],
  icon: [32, 180, 192, 512],
};

export type OutputFormat = "webp" | "png";

/** WebP is smaller; favicons are PNG because every browser takes PNG as a tab icon. */
export function outputFormat(purpose: FilePurpose): OutputFormat {
  return purpose === "icon" ? "png" : "webp";
}

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Larger images are refused before decoding (decompression bombs). */
export const MAX_INPUT_PIXELS = 50_000_000;

/** Image formats we accept, as sharp names them. SVG is rasterized, never served as SVG. */
const ACCEPTED_FORMATS = ["jpeg", "png", "webp", "svg"] as const;

export function isAcceptedFormat(format: string | undefined): format is (typeof ACCEPTED_FORMATS)[number] {
  return (ACCEPTED_FORMATS as readonly string[]).includes(format ?? "");
}

/** The widths to make for an image `originalWidth` px wide, smallest first. */
export function variantWidths(purpose: FilePurpose, originalWidth: number): number[] {
  const preset = WIDTHS[purpose];
  if (purpose === "icon") return [...preset];
  const largest = Math.min(Math.max(1, Math.round(originalWidth)), preset.at(-1)!);
  return [...new Set([...preset.filter((w) => w < largest), largest])];
}

/** The largest width a vector image (SVG) is rendered at. */
export function maxWidth(purpose: FilePurpose): number {
  return WIDTHS[purpose].at(-1)!;
}

/** The smallest variant at least `wanted` px wide, else the largest there is. */
export function pickWidth(widths: readonly number[], wanted: number): number {
  return widths.find((w) => w >= wanted) ?? widths.at(-1)!;
}

const KEY = /^[A-Za-z0-9_-]{22}$/;

/** 128 random bits, URL-safe (base64url). Doubles as the folder name in storage. */
export function newStorageKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function isStorageKey(value: string): boolean {
  return KEY.test(value);
}

/** Storage path of one variant. Only built from a checked key and an integer width. */
export function variantPath(key: string, width: number, format: OutputFormat): string {
  if (!isStorageKey(key) || !Number.isInteger(width) || width <= 0) throw new Error("invalid variant");
  return `${key}/${width}.${format}`;
}

/** Public URL of one variant (served by src/app/media). */
export function mediaUrl(key: string, width: number, format: OutputFormat): string {
  return `/media/${variantPath(key, width, format)}`;
}

/** Parses the last two URL segments `<key>/<width>.<webp|png>`; null if they are not a variant. */
export function parseVariant(key: string, file: string): { key: string; width: number; format: OutputFormat } | null {
  const match = /^([1-9][0-9]{0,4})\.(webp|png)$/.exec(file);
  if (!isStorageKey(key) || !match) return null;
  return { key, width: Number(match[1]), format: match[2] as OutputFormat };
}

/** A safe file name to keep for display: no path, no control characters, max 200 chars. */
export function cleanFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (cleaned || "file").slice(0, 200);
}

/** Part of an image to keep, as fractions (0–1) of the upright image: x/y = top left. */
export type CropArea = { x: number; y: number; width: number; height: number };

/** Event images are cropped to this shape (width / height). */
export const EVENT_IMAGE_ASPECT = 16 / 9;

/**
 * The crop in whole pixels of an image `imageWidth` × `imageHeight`, kept inside it and at
 * least 1 px; null when the area is not a usable crop.
 */
export function cropToPixels(area: CropArea, imageWidth: number, imageHeight: number) {
  const { x, y, width, height } = area;
  const fractions = [x, y, width, height];
  if (fractions.some((n) => !Number.isFinite(n)) || x < 0 || y < 0 || width <= 0 || height <= 0) return null;
  // Rounding in the browser can overshoot a little.
  if (x + width > 1.001 || y + height > 1.001) return null;
  const left = Math.min(imageWidth - 1, Math.round(x * imageWidth));
  const top = Math.min(imageHeight - 1, Math.round(y * imageHeight));
  return {
    left,
    top,
    width: Math.max(1, Math.min(imageWidth - left, Math.round(width * imageWidth))),
    height: Math.max(1, Math.min(imageHeight - top, Math.round(height * imageHeight))),
  };
}
