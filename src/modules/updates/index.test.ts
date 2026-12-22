import { describe, expect, it } from "vitest";
import { isNewer, latestRelease } from ".";

// A self-hosted instance tells its administrator when a newer release exists; it never updates itself.

const answer = (status: number, body: unknown) => () => Promise.resolve(new Response(JSON.stringify(body), { status }));

describe("isNewer", () => {
  it("compares major, minor and patch as numbers", () => {
    expect(isNewer("0.10.0", "0.9.9")).toBe(true);
    expect(isNewer("1.0.0", "0.99.99")).toBe(true);
    expect(isNewer("0.4.1", "0.4.0")).toBe(true);
    expect(isNewer("0.4.0", "0.4.0")).toBe(false);
    expect(isNewer("0.3.9", "0.4.0")).toBe(false);
  });

  it("is false for anything that is not a plain version, such as a development build", () => {
    expect(isNewer("0.5.0", "dev")).toBe(false);
    expect(isNewer("garbage", "0.4.0")).toBe(false);
    expect(isNewer("0.5.0-rc.1", "0.4.0")).toBe(false);
  });
});

describe("latestRelease", () => {
  it("reads the version from the tag of the latest release", async () => {
    expect(await latestRelease(answer(200, { tag_name: "v0.5.0" }))).toBe("0.5.0");
  });

  it("asks the dashboard of a hosted instance for the version it offers, not GitHub", async () => {
    const asked: string[] = [];
    const fetcher = (url: string) => {
      asked.push(url);
      return answer(200, { version: "0.5.1" })();
    };
    expect(await latestRelease(fetcher, "https://lidmaat.be")).toBe("0.5.1");
    expect(asked).toEqual(["https://lidmaat.be/api/v1/platform/version"]);
  });

  it("gives null when the dashboard offers nothing or answers nonsense", async () => {
    expect(await latestRelease(answer(404, {}), "https://lidmaat.be")).toBeNull();
    expect(await latestRelease(answer(200, { version: "latest" }), "https://lidmaat.be")).toBeNull();
  });

  it("gives null when GitHub refuses, answers nonsense or is unreachable", async () => {
    expect(await latestRelease(answer(404, { message: "Not Found" }))).toBeNull();
    expect(await latestRelease(answer(200, { tag_name: "<script>" }))).toBeNull();
    expect(await latestRelease(answer(200, {}))).toBeNull();
    expect(await latestRelease(() => Promise.reject(new Error("offline")))).toBeNull();
  });
});
