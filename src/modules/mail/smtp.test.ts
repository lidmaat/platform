import { describe, expect, it } from "vitest";
import { needsStartTls } from "./worker";

describe("needsStartTls", () => {
  it("requires STARTTLS for plain SMTP to another machine", () => {
    expect(needsStartTls("smtp://user:pass@smtp.example.org:587")).toBe(true);
    expect(needsStartTls("smtps://user:pass@smtp.example.org:465")).toBe(false);
    expect(needsStartTls("smtp://localhost:1025")).toBe(false);
    // A test mail catcher on a private network, when the installation says so.
    expect(needsStartTls("smtp://mailpit:1025", true)).toBe(false);
    expect(needsStartTls("smtp://mailpit:1025")).toBe(true);
    expect(needsStartTls("smtp://127.0.0.1:1025")).toBe(false);
  });
});
