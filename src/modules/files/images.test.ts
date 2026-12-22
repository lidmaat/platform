import { crc32 } from "node:zlib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { InvalidCropError, processImage, UnsupportedImageError } from "./images";

const photo = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#0e5a66" } });

describe("processImage", () => {
  it("makes WebP variants without any metadata (GPS, camera)", async () => {
    const jpeg = await photo(1200, 800)
      .jpeg()
      .withExif({ IFD0: { Make: "Phone", Model: "X" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 3/1 0/1" } })
      .toBuffer();
    expect((await sharp(jpeg).metadata()).exif).toBeDefined();

    const image = await processImage(jpeg, "image");
    expect(image.format).toBe("jpeg");
    expect(image.variants.map((v) => [v.width, v.height])).toEqual([
      [480, 320],
      [960, 640],
      [1200, 800],
    ]);
    for (const variant of image.variants) {
      const meta = await sharp(variant.data).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
    }
  });

  it("turns photos upright from the EXIF orientation", async () => {
    // Stored landscape, shown portrait (orientation 6 = rotate 90°).
    const jpeg = await photo(600, 400).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const [variant] = (await processImage(jpeg, "image")).variants;
    expect([variant!.width, variant!.height]).toEqual([400, 600]);
  });

  it("keeps transparency for logos and cuts their empty margins", async () => {
    // 300 × 100 transparent, with a half-transparent 200 × 50 block in the middle.
    const block = await sharp({ create: { width: 200, height: 50, channels: 4, background: { r: 14, g: 90, b: 102, alpha: 0.5 } } })
      .png()
      .toBuffer();
    const png = await sharp({ create: { width: 300, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: block, left: 50, top: 25 }])
      .png()
      .toBuffer();
    const image = await processImage(png, "logo");
    expect(image.variants.map((v) => [v.width, v.height])).toEqual([
      [128, 32],
      [200, 50],
    ]);
    expect((await sharp(image.variants[0]!.data).metadata()).hasAlpha).toBe(true);
  });

  it("also cuts a white margin, but leaves photos alone", async () => {
    const block = await photo(100, 100).png().toBuffer();
    const white = await sharp({ create: { width: 400, height: 400, channels: 3, background: "#ffffff" } })
      .composite([{ input: block, left: 150, top: 150 }])
      .jpeg()
      .toBuffer();
    expect((await processImage(white, "logo")).variants.at(-1)!.width).toBeLessThanOrEqual(102);
    expect((await processImage(white, "image")).variants.at(-1)!.width).toBe(400);
  });

  it("keeps a logo that is one plain color", async () => {
    const plain = await photo(300, 100).png().toBuffer();
    expect((await processImage(plain, "logo")).variants.at(-1)!.width).toBe(300);
  });

  it("makes icons square PNGs in every size, the image centered", async () => {
    const icon = await processImage(await photo(300, 100).png().toBuffer(), "icon");
    expect(icon.variants.map((v) => [v.width, v.height])).toEqual([
      [32, 32],
      [180, 180],
      [192, 192],
      [512, 512],
    ]);
    const meta = await sharp(icon.variants[3]!.data).metadata();
    expect([meta.format, meta.hasAlpha]).toEqual(["png", true]);
  });

  it("crops the upright image before resizing", async () => {
    // Left half red, right half blue; keep only the right half.
    const half = (color: string) =>
      sharp({ create: { width: 500, height: 300, channels: 3, background: color } })
        .png()
        .toBuffer();
    const both = await sharp({ create: { width: 1000, height: 300, channels: 3, background: "#000" } })
      .composite([
        { input: await half("#ff0000"), left: 0, top: 0 },
        { input: await half("#0000ff"), left: 500, top: 0 },
      ])
      .jpeg()
      .toBuffer();
    const image = await processImage(both, "image", { x: 0.5, y: 0, width: 0.5, height: 1 });
    const largest = image.variants.at(-1)!;
    expect([largest.width, largest.height]).toEqual([500, 300]);
    const { dominant } = await sharp(largest.data).stats();
    expect(dominant.b).toBeGreaterThan(200);
    expect(dominant.r).toBeLessThan(50);
  });

  it("crops in the upright orientation (EXIF)", async () => {
    // Stored 600×400, shown 400×600: a crop of the top half is 400×300.
    const jpeg = await photo(600, 400).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const [variant] = (await processImage(jpeg, "image", { x: 0, y: 0, width: 1, height: 0.5 })).variants;
    expect([variant!.width, variant!.height]).toEqual([400, 300]);
  });

  it("refuses a crop outside the image", async () => {
    const png = await photo(100, 100).png().toBuffer();
    await expect(processImage(png, "image", { x: 0.8, y: 0, width: 0.5, height: 1 })).rejects.toBeInstanceOf(InvalidCropError);
  });

  it("renders SVG to pixels at the largest width", async () => {
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><script>alert(1)</script><rect width="40" height="20" fill="#0e5a66"/></svg>`,
    );
    const image = await processImage(svg, "logo");
    expect(image.format).toBe("svg");
    expect(image.variants.map((v) => [v.width, v.height])).toEqual([
      [128, 64],
      [256, 128],
      [512, 256],
    ]);
    expect((await sharp(image.variants[2]!.data).metadata()).format).toBe("webp");
  });

  it("refuses what is not a supported image", async () => {
    const gif = await photo(10, 10).gif().toBuffer();
    for (const input of [Buffer.from("hello"), Buffer.from("<html><script></script></html>"), gif]) {
      await expect(processImage(input, "image")).rejects.toBeInstanceOf(UnsupportedImageError);
    }
  });

  it("refuses images with too many pixels before decoding them", async () => {
    // A tiny PNG whose header claims 20000 × 20000 px.
    const png = Buffer.from(await photo(1, 1).png().toBuffer());
    png.writeUInt32BE(20_000, 16);
    png.writeUInt32BE(20_000, 20);
    png.writeUInt32BE(crc32(png.subarray(12, 29)), 29);
    await expect(processImage(png, "image")).rejects.toBeInstanceOf(UnsupportedImageError);
  });
});
