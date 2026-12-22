import { describe, expect, it } from "vitest";
import { createApi, OPENAPI_CONFIG } from "./app";
import { DomainError, ERRORS } from "@/core/errors";
import { ApiError, domainApiError } from "./problem";

describe("OpenAPI document", () => {
  const document = createApi().getOpenAPI31Document(OPENAPI_CONFIG);

  describe("OpenAPI document", () => {
    it("has no shared schema that is itself nullable", () => {
      // `Schema.nullable()` on a registered schema makes the component nullable everywhere
      // it is used, and so the generated client types too: use orNull().
      const nullable = Object.entries(document.components?.schemas ?? {})
        .filter(([, schema]) => "type" in schema && Array.isArray(schema.type) && schema.type.includes("null"))
        .map(([name]) => name);
      expect(nullable).toEqual([]);
    });

    it("gives `code` as an enum of every error code, so clients can switch on it", () => {
      const problem = document.components?.schemas?.Problem as { properties: { code: { enum?: string[] } } };
      expect(problem.properties.code.enum).toEqual(Object.keys(ERRORS));
    });

    it("lists the routes that answer with a file, a stream or a callback", () => {
      const paths = Object.keys(document.paths ?? {});
      for (const path of [
        "/api/v1/orders/{token}/tickets.pdf",
        "/api/v1/performances/{id}/guests.csv",
        "/api/v1/performances/{id}/name-cards.pdf",
        "/api/v1/realtime/stream",
        "/api/v1/webhooks/{provider}",
      ])
        expect(paths).toContain(path);
    });

    it("names the permission a staff route needs", () => {
      expect(document.paths?.["/api/v1/orders"]?.get?.description).toContain("Needs the permission `orders.view`.");
    });
  });
});

describe("problem", () => {
  describe("domainApiError", () => {
    it("gives a code its status and detail from the registry", () => {
      expect(domainApiError(new DomainError("venue_not_found"))).toEqual(new ApiError(404, "venue_not_found", ERRORS.venue_not_found[1]));
    });

    it("carries the field problems along", () => {
      const err = domainApiError(new DomainError("publish_blocked", [{ path: "no_performances", message: "" }]));
      expect(err).toMatchObject({ status: 409, code: "publish_blocked", errors: [{ path: "no_performances", message: "" }] });
    });

    it("leaves `errors` out when there are no problems", () => {
      expect(domainApiError(new DomainError("last_admin")).errors).toBeUndefined();
    });
  });
});
