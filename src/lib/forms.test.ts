import { describe, expect, it } from "vitest";
import { type ErrorCode, ERRORS } from "@/core/errors";
import en from "@/i18n/messages/en.json";
import nl from "@/i18n/messages/nl.json";
import { errorField } from "./forms";

describe("errorField", () => {
  const fields = { venue_name_taken: "name", endsAt: "endTime", "label.en": "label-en", address: "street" };
  const problem = (code: string, paths: string[] = []) => ({
    type: "about:blank",
    title: "",
    status: 400,
    code,
    errors: paths.map((path) => ({ path, message: "" })),
  });

  it("finds the field by error code", () => {
    expect(errorField(problem("venue_name_taken"), fields)).toBe("name");
    expect(errorField(problem("venue_in_use"), fields)).toBeNull();
  });

  it("finds the field of an invalid request by body path, exact or by its first part", () => {
    expect(errorField(problem("invalid_request", ["capacity", "endsAt"]), fields)).toBe("endTime");
    expect(errorField(problem("invalid_request", ["label.en"]), fields)).toBe("label-en");
    expect(errorField(problem("invalid_request", ["address.city"]), fields)).toBe("street");
    expect(errorField(problem("invalid_request", ["notes"]), fields)).toBeNull();
    expect(errorField(problem("invalid_request"), fields)).toBeNull();
  });
});

/** Codes with no message of their own in `errors`: the generic texts in `common`, or a screen that handles them itself. */
const WITHOUT_MESSAGE = {
  not_signed_in: true,
  forbidden: true,
  not_staff: true,
  missing_permission: true,
  origin_not_allowed: true,
  not_found: true,
  method_not_allowed: true,
  unsupported_media_type: true,
  http_error: true,
  too_many_requests: true,
  too_many_streams: true,
  internal_error: true,
  database_unavailable: true,
  // Only monitoring asks for it (GET /health/worker), never a page.
  worker_late: true,
  mail_late: true,
  already_set_up: true,
  not_set_up: true,
  revision_conflict: true,
} satisfies Partial<Record<ErrorCode, true>>;

describe("errors messages", () => {
  for (const [language, messages] of [
    ["nl", nl],
    ["en", en],
  ] as const) {
    it(`${language}: every error code a page can get has a message, and every message is for a real code`, () => {
      const have = Object.keys(messages.errors);
      const want = (Object.keys(ERRORS) as ErrorCode[]).filter((code) => !(code in WITHOUT_MESSAGE));
      expect(want.filter((code) => !have.includes(code))).toEqual([]);
      expect(have.filter((code) => !(code in ERRORS))).toEqual([]);
    });
  }
});
