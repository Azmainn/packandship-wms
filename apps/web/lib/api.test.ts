import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { api, ApiFailure, ApiTimeout, messageOf } from "./api";

const replace = vi.fn();
const answer = (status: number, body: unknown) =>
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json(body, { status })));
const fails = (error: unknown) => vi.stubGlobal("fetch", () => Promise.reject(error as Error));
const thrown = (call: Promise<unknown>) =>
  call.then(
    () => null,
    (error: unknown) => error,
  );

beforeEach(() => {
  replace.mockReset();
  vi.stubGlobal("window", { location: { replace } });
});
afterEach(() => vi.unstubAllGlobals());

describe("api", () => {
  it.each(["UNAUTHENTICATED", "SESSION_EXPIRED"])("%s opens the sign in page", async (code) => {
    answer(401, { code, message: "Sign in again." });
    const error = await thrown(api("/api/v1/users", { schema: z.unknown() }));
    expect(error).toBeInstanceOf(ApiFailure);
    expect(replace).toHaveBeenCalledExactlyOnceWith("/sign-in");
  });

  it("a wrong password stays on the page", async () => {
    answer(401, { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
    await thrown(api("/api/auth/sign-in/email", { body: {}, schema: z.unknown() }));
    expect(replace).not.toHaveBeenCalled();
  });

  it("a write with no answer in time is unknown, never failed", async () => {
    fails(new DOMException("timed out", "TimeoutError"));
    const write = await thrown(api("/api/v1/invites", { body: {}, schema: z.unknown() }));
    expect(write).toBeInstanceOf(ApiTimeout);
    expect(messageOf(write)).toContain("may or may not have gone through");
    const read = await thrown(api("/api/v1/invites", { schema: z.unknown() }));
    expect(messageOf(read)).toBe("This took too long. Try again.");
  });
});
