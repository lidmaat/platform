import { describe, expect, it } from "vitest";
import {
  cleanFilename,
  cropToPixels,
  isStorageKey,
  mediaUrl,
  newStorageKey,
  parseVariant,
  pickWidth,
  variantPath,
  variantWidths,
} from "./files";

describe("variantWidths", () => {
  it("makes every preset width the original can fill", () => {
    expect(variantWidths("image", 3000)).toEqual([480, 960, 1600, 2400]);
    expect(variantWidths("logo", 512)).toEqual([128, 256, 512]);
  });

  it("never upscales: the original width is the largest", () => {
    expect(variantWidths("image", 1000)).toEqual([480, 960, 1000]);
    expect(variantWidths("image", 300)).toEqual([300]);
    expect(variantWidths("logo", 200.4)).toEqual([128, 200]);
  });

  it("gives icons every size", () => {
    expect(variantWidths("icon", 64)).toEqual([32, 180, 192, 512]);
  });
});

describe("pickWidth", () => {
  it("takes the smallest variant that is wide enough, else the largest", () => {
    expect(pickWidth([480, 960, 1600], 500)).toBe(960);
    expect(pickWidth([480, 960, 1600], 480)).toBe(480);
    expect(pickWidth([480, 960], 4000)).toBe(960);
  });
});

describe("storage keys", () => {
  it("are 22 URL-safe characters and different every time", () => {
    const a = newStorageKey();
    expect(isStorageKey(a)).toBe(true);
    expect(a).not.toBe(newStorageKey());
  });

  it("refuse anything that could leave the storage folder", () => {
    for (const bad of ["../../../etc/passwd", "a/b", "", "x".repeat(23), "aaaaaaaaaaaaaaaaaaaa.."]) {
      expect(isStorageKey(bad)).toBe(false);
      expect(() => variantPath(bad, 128, "webp")).toThrow();
    }
    expect(() => variantPath(newStorageKey(), 1.5, "webp")).toThrow();
  });

  it("build and parse media URLs", () => {
    const key = newStorageKey();
    expect(mediaUrl(key, 960, "webp")).toBe(`/media/${key}/960.webp`);
    expect(parseVariant(key, "960.webp")).toEqual({ key, width: 960, format: "webp" });
    expect(parseVariant(key, "32.png")).toEqual({ key, width: 32, format: "png" });
    for (const file of ["0.webp", "960.jpg", "960.svg", "0960.webp", "960.webp/", "123456.webp", "../960.webp"]) {
      expect(parseVariant(key, file)).toBeNull();
    }
    expect(parseVariant("..", "960.webp")).toBeNull();
  });
});

describe("cleanFilename", () => {
  it("keeps only the base name, without control characters", () => {
    expect(cleanFilename("C:\\Users\\me\\logo.png")).toBe("logo.png");
    expect(cleanFilename("../../x\n.jpg")).toBe("x.jpg");
    expect(cleanFilename("")).toBe("file");
    expect(cleanFilename("a".repeat(300))).toHaveLength(200);
  });
});

describe("cropToPixels", () => {
  it("turns fractions into whole pixels", () => {
    expect(cropToPixels({ x: 0.1, y: 0.25, width: 0.5, height: 0.5 }, 1000, 800)).toEqual({ left: 100, top: 200, width: 500, height: 400 });
  });

  it("stays inside the image, also with a little overshoot from the browser", () => {
    expect(cropToPixels({ x: 0.5, y: 0, width: 0.5004, height: 1 }, 1000, 800)).toEqual({ left: 500, top: 0, width: 500, height: 800 });
    expect(cropToPixels({ x: 0, y: 0, width: 0.0001, height: 0.0001 }, 1000, 800)).toEqual({ left: 0, top: 0, width: 1, height: 1 });
  });

  it("refuses what is no crop", () => {
    for (const area of [
      { x: -0.1, y: 0, width: 0.5, height: 0.5 },
      { x: 0, y: 0, width: 0, height: 0.5 },
      { x: 0.6, y: 0, width: 0.6, height: 0.5 },
      { x: Number.NaN, y: 0, width: 0.5, height: 0.5 },
    ]) {
      expect(cropToPixels(area, 1000, 800)).toBeNull();
    }
  });
});
