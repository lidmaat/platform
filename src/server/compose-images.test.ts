import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Dependabot updates the pinned Postgres in compose.prod.yaml, but it does not read deploy/hosted/instance.yaml (not a compose*.yaml
// name, and the dashboard asks for that name at every release tag). This test fails the bump's PR until the hosted instance has it too.

const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../..", file), "utf8");
const postgresImages = (compose: string) => [...compose.matchAll(/^\s*image:\s*(postgres:\S+)\s*$/gm)].map((m) => m[1]);

describe("the Postgres image of a hosted instance", () => {
  const selfHosted = postgresImages(read("compose.prod.yaml"));
  const hosted = postgresImages(read("deploy/hosted/instance.yaml"));

  it("is pinned by digest in both files", () => {
    for (const image of [...selfHosted, ...hosted]) expect(image).toMatch(/^postgres:\d+\.\d+@sha256:[0-9a-f]{64}$/);
    expect(hosted.length).toBeGreaterThan(0);
  });

  it("is the one compose.prod.yaml runs (update deploy/hosted/instance.yaml with every Postgres bump)", () => {
    expect(new Set([...selfHosted, ...hosted])).toEqual(new Set(selfHosted.slice(0, 1)));
  });
});
