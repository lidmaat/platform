import sharp, { type Metadata, type Sharp } from "sharp";
import { createGate } from "@/core/security/throttle";
import { processState } from "@/server/process-state";
import { type CropArea, cropToPixels, type FilePurpose, isAcceptedFormat, MAX_INPUT_PIXELS, maxWidth, variantWidths } from "@/core/files";

// Turns an uploaded image into WebP variants (src/core/files.ts). Every variant is encoded
// fresh from the original, so no metadata survives: EXIF (GPS, camera), XMP, comments.
// SVG is rendered to pixels here; it is never served as SVG (scripts, external links).
// Logos and icons also lose their empty margins; icons become square PNGs.

const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

export class UnsupportedImageError extends Error {}

/** The crop area does not fit the image. */
export class InvalidCropError extends Error {}

export type ImageVariant = { width: number; height: number; data: Buffer };

export type ProcessedImage = {
  /** As sharp detected it from the bytes, not from the file name or the browser. */
  format: "jpeg" | "png" | "webp" | "svg";
  variants: ImageVariant[];
};

const MIME: Record<ProcessedImage["format"], string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  svg: "image/svg+xml",
};

export const mimeTypeOf = (format: ProcessedImage["format"]) => MIME[format];

// Highest DPI sharp accepts for vector input.
const MAX_DENSITY = 100_000;

// Decoding and resizing a large image takes a lot of memory and CPU: two at a time, one thread
// each, however many uploads arrive together. The others wait.
sharp.concurrency(1);
const MAX_PARALLEL = 2;
const gate = processState("images.gate", () => createGate(MAX_PARALLEL));

/** `crop`: the part to keep (fractions of the upright image), before resizing. */
export function processImage(input: Buffer, purpose: FilePurpose, crop?: CropArea): Promise<ProcessedImage> {
  return gate.run(() => process(input, purpose, crop));
}

async function process(input: Buffer, purpose: FilePurpose, crop?: CropArea): Promise<ProcessedImage> {
  let meta: Metadata;
  try {
    meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch {
    throw new UnsupportedImageError("not an image");
  }
  if (!isAcceptedFormat(meta.format)) throw new UnsupportedImageError(`format ${meta.format ?? "unknown"}`);
  if (!meta.width || !meta.height) throw new UnsupportedImageError("no size");

  const format = meta.format;
  let density: number | undefined;
  let width = meta.autoOrient?.width ?? meta.width;
  let height = meta.autoOrient?.height ?? meta.height;
  if (format === "svg") {
    // SVG has no real pixel size: render it as wide as the largest variant.
    density = Math.min(MAX_DENSITY, (72 * maxWidth(purpose)) / meta.width);
    width = Math.round((meta.width * density) / 72);
    height = Math.round((meta.height * density) / 72);
  }
  const area = crop ? cropToPixels(crop, width, height) : null;
  if (crop && !area) throw new InvalidCropError("crop outside the image");
  const decode = (data: Buffer, dpi: number | undefined) => sharp(data, { limitInputPixels: MAX_INPUT_PIXELS, density: dpi }).autoOrient();

  let source = input;
  const variants: ImageVariant[] = [];
  try {
    if (area) {
      // Lossless in between: the variants are encoded once, from this.
      const { data, info } = await decode(input, density).extract(area).png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
      source = data;
      width = info.width;
      density = undefined;
    }
    if (purpose === "logo" || purpose === "icon") {
      // Logos often come with empty or white margins: cut them, so the logo fills its box.
      const trimmed = await trimMargins(decode(source, density));
      if (trimmed) {
        source = trimmed.data;
        width = trimmed.width;
        density = undefined;
      }
    }
    for (const target of variantWidths(purpose, width)) {
      const image = decode(source, density);
      const { data, info } = await (
        purpose === "icon"
          ? image.resize({ width: target, height: target, fit: "contain", background: TRANSPARENT }).png({ compressionLevel: 9 })
          : image.resize({ width: target, withoutEnlargement: true }).webp({ quality: 82, effort: 4 })
      ).toBuffer({ resolveWithObject: true });
      variants.push({ width: info.width, height: info.height, data });
    }
  } catch {
    throw new UnsupportedImageError("could not convert");
  }
  return { format, variants };
}

/** The image without its uniform border (lossless PNG), or null if there is nothing else. */
async function trimMargins(image: Sharp): Promise<{ data: Buffer; width: number } | null> {
  try {
    const { data, info } = await image.trim({ threshold: 10 }).png().toBuffer({ resolveWithObject: true });
    return { data, width: info.width };
  } catch {
    return null;
  }
}
