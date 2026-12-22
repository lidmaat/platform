import { describe, expect, it, vi } from "vitest";
import { mayLeave } from "./use-unsaved-guard";

// A link on a page with unsaved changes: it saves first when it can, and otherwise asks. It never does nothing.

describe("mayLeave", () => {
  it("leaves without asking when saving first succeeds", async () => {
    const confirm = vi.fn(() => false);
    expect(await mayLeave(async () => true, confirm)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks when saving fails (a conflict, no network), and leaves only when the person agrees", async () => {
    const failedSave = async () => false;
    expect(await mayLeave(failedSave, () => true)).toBe(true);
    expect(await mayLeave(failedSave, () => false)).toBe(false);
    const throwing = async (): Promise<boolean> => {
      throw new Error("offline");
    };
    expect(await mayLeave(throwing, () => true)).toBe(true);
  });

  it("asks when there is nothing to save first with (e.g. after a save conflict)", async () => {
    const confirm = vi.fn(() => true);
    expect(await mayLeave(undefined, confirm)).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
  });
});
