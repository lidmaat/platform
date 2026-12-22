import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, AUDIT_GROUPS } from "@/core/audit";
import { LOCALES } from "@/core/locale";
import en from "./messages/en.json";
import nl from "./messages/nl.json";

const catalogs = { nl, en };

/** "a.b.c" for every text, with its {placeholders}. */
function flatten(obj: object, prefix = ""): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(obj).flatMap(([key, value]) =>
      typeof value === "string"
        ? [[`${prefix}${key}`, [...value.matchAll(/\{(\w+)/g)].map((m) => m[1]!).sort()]]
        : Object.entries(flatten(value as object, `${prefix}${key}.`)),
    ),
  );
}

describe("messages", () => {
  it("has a catalog for every language", () => {
    expect(Object.keys(catalogs).sort()).toEqual([...LOCALES].sort());
  });

  // nl.json is the source; every other language has exactly the same keys and placeholders.
  it.each(LOCALES.filter((l) => l !== "nl"))("%s matches nl", (locale) => {
    expect(flatten(catalogs[locale])).toEqual(flatten(nl));
  });

  // The audit log page shows these by key; a new action without a text would show its key.
  it("has a text for every audit action and group", () => {
    const keys = Object.keys(flatten(nl));
    for (const action of AUDIT_ACTIONS) expect(keys).toContain(`audit.actions.${action}`);
    for (const group of AUDIT_GROUPS) expect(keys).toContain(`audit.groups.${group}`);
  });
});
