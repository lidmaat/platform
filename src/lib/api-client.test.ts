import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest, TIMEOUT_MS, UPLOAD_TIMEOUT_MS } from "./api-client";

describe("apiRequest", () => {
  let timer: AbortController;
  let timeout: ReturnType<typeof vi.spyOn>;
  const fetchMock = vi.fn<typeof fetch>();
  const call = () => apiRequest("DELETE", "/events/{id}", { params: { id: "a" } });

  beforeEach(() => {
    timer = new AbortController();
    timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("gives up with its own code when the server does not answer in time", async () => {
    fetchMock.mockImplementation(
      (_url, init) => new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    const result = call();
    timer.abort();
    expect(await result).toMatchObject({ ok: false, problem: { code: "timeout" } });
    expect(timeout).toHaveBeenCalledWith(TIMEOUT_MS);
  });

  it("does not take a success whose body broke off for one without data", async () => {
    fetchMock.mockImplementation(async () => {
      timer.abort();
      return new Response('{"id":', { status: 200 });
    });
    expect(await call()).toMatchObject({ ok: false, problem: { code: "timeout" } });
  });

  it("calls a lost connection a network error", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await call()).toMatchObject({ ok: false, problem: { code: "network_error" } });
  });

  it("gives an upload longer", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    // The path does not matter here, only that the body is a form.
    await apiRequest("POST", "/files" as never, { body: new FormData() });
    expect(timeout).toHaveBeenCalledWith(UPLOAD_TIMEOUT_MS);
  });
});
