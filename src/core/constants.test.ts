import { describe, expect, it } from "vitest";
import { ROUTES } from "./constants";

describe("ROUTES", () => {
  it("builds paths for an event and its dates", () => {
    expect(ROUTES.event("play")).toBe("/dashboard/tickets/events/play");
    expect(ROUTES.eventDateSeats("play", "2027-01-02")).toBe("/dashboard/tickets/events/play/2027-01-02/seats");
    expect(ROUTES.publicPerformance("play", "2027-01-02")).toBe("/e/play/2027-01-02");
  });

  it("encodes tokens in the auth links", () => {
    expect(ROUTES.resetPassword("a/b c")).toBe("/dashboard/auth/reset-password/a%2Fb%20c");
    expect(ROUTES.invite("x?y")).toBe("/dashboard/auth/invite/x%3Fy");
  });

  it("keeps every static path absolute", () => {
    for (const value of Object.values(ROUTES)) {
      if (typeof value === "string") expect(value.startsWith("/")).toBe(true);
    }
  });
});
