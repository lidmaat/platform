import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withEnv } from "@test/helpers";
import { checkStorage } from "./index";

describe("checkStorage", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "lidmaat-storage-"));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("creates a missing folder and leaves nothing behind", () => {
    const dir = path.join(root, "not", "there", "yet");
    return withEnv({ STORAGE_DIR: dir }, async () => {
      await checkStorage();
      expect((await stat(dir)).isDirectory()).toBe(true);
      expect(await readdir(dir)).toEqual([]);
    });
  });

  it("says which folder it cannot use", async () => {
    // A file where the folder should be.
    const blocked = path.join(root, "file");
    await writeFile(blocked, "x");
    await withEnv({ STORAGE_DIR: path.join(blocked, "storage") }, async () => {
      await expect(checkStorage()).rejects.toThrow(/STORAGE_DIR \(.*file.*storage\) cannot be created or written to/);
    });
  });
});
