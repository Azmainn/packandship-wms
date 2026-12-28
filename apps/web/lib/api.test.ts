import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { api, ApiFailure, ApiTimeout, endedAfterUnclear, isSignedOut, messageOf } from "./api";
import { openForm } from "./open-form";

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
  it.each(["UNAUTHENTICATED", "SESSION_EXPIRED", "UNAUTHORIZED"])(
    "%s: a read opens the sign in page, a write keeps the form",
    async (code) => {
      answer(401, { code, message: "Sign in again." });
      const error = await thrown(api("/api/v1/users", { schema: z.unknown() }));
      expect(error).toBeInstanceOf(ApiFailure);
      expect(replace).toHaveBeenCalledExactlyOnceWith("/sign-in");
      const write = await thrown(api("/api/v1/invites", { body: {}, schema: z.unknown() }));
      expect(messageOf(write)).toContain("nothing was saved");
      expect(replace).toHaveBeenCalledOnce();
    },
  );

  it("no read leaves the page while a form is open, whoever started it", async () => {
    answer(401, { code: "UNAUTHENTICATED", message: "Sign in again." });
    const read = () => thrown(api("/api/v1/skus", { schema: z.unknown() }));
    const close = openForm();
    const closeSecond = openForm();
    closeSecond();
    expect(messageOf(await read())).toContain("Sign in again in a new tab");
    // Open when it started, or open when the answer comes: either is enough.
    const startedBehind = read();
    close();
    expect(isSignedOut(await startedBehind)).toBe(true);
    const startedBefore = read();
    const closeThird = openForm();
    await startedBefore;
    closeThird();
    expect(replace).not.toHaveBeenCalled();
    await read();
    expect(replace).toHaveBeenCalledExactlyOnceWith("/sign-in");
  });

  it("an ended session after an unclear try says nothing about that try, until one is saved", async () => {
    const send = (path = "/api/v1/things", method: "POST" | "PATCH" = "POST") =>
      thrown(api(path, { method, body: {}, schema: z.unknown() }));
    const ended = async (...to: Parameters<typeof send>) => {
      answer(401, { code: "SESSION_EXPIRED", message: "x" });
      return send(...to);
    };
    const unclear = [
      () => fails(new DOMException("timed out", "TimeoutError")),
      () => fails(new TypeError("fetch failed")),
      () => answer(500, { code: "INTERNAL_ERROR", message: "x" }),
    ];
    for (const lose of unclear) {
      expect(messageOf(await ended())).toContain("nothing was saved");
      lose();
      await send();
      // A refusal in between does not say what became of the first.
      answer(409, { code: "X", message: "x" });
      await send();
      for (let i = 0; i < 2; i++) {
        const error = await ended();
        expect(messageOf(error)).toMatch(/^Your session has ended\. .*check what was saved/);
        expect(messageOf(error)).not.toMatch(/(nothing|not) (was )?saved/);
        expect([isSignedOut(error), endedAfterUnclear(error)]).toEqual([true, true]);
      }
      // Another write is not this one.
      expect(endedAfterUnclear(await ended("/api/v1/others"))).toBe(false);
      expect(endedAfterUnclear(await ended("/api/v1/things", "PATCH"))).toBe(false);
      answer(200, {});
      expect(await send()).toBeNull();
    }
  });

  it("says whom the page was drawn for, and starts afresh when it is someone else now", async () => {
    const sent: Headers[] = [];
    const stub = (status: number, body: unknown) =>
      vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
        sent.push(new Headers(init.headers));
        return Promise.resolve(Response.json(body, { status }));
      });
    const setItem = vi.fn();
    vi.stubGlobal("window", {
      location: { replace, pathname: "/orders", search: "?q=typed" },
      sessionStorage: { setItem },
    });
    stub(200, {});
    await api("/api/v1/things", { schema: z.unknown() });
    vi.stubGlobal("document", { querySelector: () => ({ getAttribute: () => "person-1" }) });
    await api("/api/v1/things", { schema: z.unknown() });
    await api("/api/v1/things", { body: {}, schema: z.unknown() });
    expect(sent.map((h) => h.get("x-signed-in-as"))).toEqual([null, "person-1", "person-1"]);
    expect(replace).not.toHaveBeenCalled();

    stub(409, { code: "SIGNED_IN_AS_ANOTHER", message: "x" });
    const settled = vi.fn();
    void api("/api/v1/things", { body: {}, schema: z.unknown() }).then(settled, settled);
    await vi.waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith("/orders"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    // No form says that anything failed, and nothing of either person is kept.
    expect(settled).not.toHaveBeenCalled();
    expect(setItem.mock.calls).toEqual([["pns_someone_else", "1"]]);
  });

  it("a DELETE is a write: no answer is unclear, and an ended session keeps the page", async () => {
    const path = "/api/v1/clients/c/stores/s/connection";
    const remove = () => thrown(api(path, { method: "DELETE", schema: z.unknown() }));
    answer(401, { code: "SESSION_EXPIRED", message: "x" });
    expect(messageOf(await remove())).toContain("nothing was saved");
    fails(new DOMException("timed out", "TimeoutError"));
    const lost = await remove();
    expect(lost).toBeInstanceOf(ApiTimeout);
    expect(lost).toMatchObject({ write: true });
    expect(messageOf(lost)).toContain("may or may not have gone through");
    answer(401, { code: "SESSION_EXPIRED", message: "x" });
    expect(endedAfterUnclear(await remove())).toBe(true);
    // One request a call, sent as a DELETE without a body, and never repeated by itself.
    const sent = vi.fn((_path: string, _init: RequestInit) => Promise.resolve(Response.json({})));
    vi.stubGlobal("fetch", sent);
    await remove();
    expect(sent).toHaveBeenCalledExactlyOnceWith(
      path,
      expect.objectContaining({ method: "DELETE", body: null }),
    );
    answer(401, { code: "SESSION_EXPIRED", message: "x" });
    expect(endedAfterUnclear(await remove())).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  it("a write with a key is remembered by its key, so another record is not mistaken for it", async () => {
    const send = (idempotencyKey: string) =>
      thrown(api("/api/v1/things", { body: {}, schema: z.unknown(), idempotencyKey }));
    fails(new TypeError("fetch failed"));
    await send("first");
    answer(401, { code: "SESSION_EXPIRED", message: "x" });
    expect(endedAfterUnclear(await send("second"))).toBe(false);
    expect(endedAfterUnclear(await send("first"))).toBe(true);
    // Nor does the second one's save settle the first.
    answer(200, {});
    await send("second");
    answer(401, { code: "SESSION_EXPIRED", message: "x" });
    expect(endedAfterUnclear(await send("first"))).toBe(true);
  });

  it("knows it by a flag, not by the words", () => {
    const words = "Your session has ended.";
    expect(endedAfterUnclear(new ApiFailure(401, "SESSION_EXPIRED", words, undefined, true))).toBe(
      true,
    );
    expect(endedAfterUnclear(new ApiFailure(401, "SESSION_EXPIRED", words))).toBe(false);
  });

  it("sends the idempotency key only when it is given one", async () => {
    const sent = vi.fn((_path: string, _init: RequestInit) => Promise.resolve(Response.json({})));
    vi.stubGlobal("fetch", sent);
    const headers = () => new Headers(sent.mock.lastCall![1].headers);
    await api("/api/x", { body: {}, schema: z.unknown(), idempotencyKey: "k-1" });
    expect(headers().get("idempotency-key")).toBe("k-1");
    expect(headers().get("content-type")).toBe("application/json");
    await api("/api/x", { body: {}, schema: z.unknown() });
    expect(headers().has("idempotency-key")).toBe(false);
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
    const readByPost = await thrown(
      api("/api/v1/invites/preview", { body: {}, schema: z.unknown(), readOnly: true }),
    );
    expect(messageOf(readByPost)).toBe("This took too long. Try again.");
    const own = await thrown(
      api("/api/v1/invites/accept", { body: {}, schema: z.unknown(), unsure: "Sign in." }),
    );
    expect(messageOf(own)).toBe("Sign in.");
  });

  it("sets the limit, and it also covers an answer that stops halfway", async () => {
    const limit = vi.spyOn(AbortSignal, "timeout");
    let signal: unknown;
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
      signal = init.signal;
      const body = new ReadableStream({
        start: (c) => c.error(new DOMException("timed out", "TimeoutError")),
      });
      return Promise.resolve(new Response(body));
    });
    const error = await thrown(api("/api/v1/users", { schema: z.unknown() }));
    expect(error).toBeInstanceOf(ApiTimeout);
    expect(limit).toHaveBeenCalledExactlyOnceWith(30_000);
    expect(signal).toBe(limit.mock.results[0]?.value);
    limit.mockRestore();
  });

  it("an answer that isn't JSON still gives a readable error", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("<html>", { status: 502 })));
    const error = await thrown(api("/api/v1/users", { schema: z.unknown() }));
    expect(error).toMatchObject({ status: 502, code: "HTTP_502" });
    expect(messageOf(error)).toBe("Something went wrong. Try again.");
  });

  it("a refusal keeps the API's code, message and details", async () => {
    const body = { code: "VALIDATION_FAILED", message: "Bad email", details: { issues: [] } };
    answer(422, body);
    const error = await thrown(api("/api/v1/invites", { body: {}, schema: z.unknown() }));
    expect(error).toBeInstanceOf(ApiFailure);
    expect(error).toMatchObject({ status: 422, ...body });
    expect(messageOf(error)).toBe("Bad email");
  });

  it("an answer of the wrong shape is refused, not passed on", async () => {
    answer(200, { items: "none" });
    const error = await thrown(
      api("/api/v1/users", { schema: z.object({ items: z.array(z.string()) }) }),
    );
    expect(error).toBeInstanceOf(z.ZodError);
    expect(messageOf(error)).toBe("Something went wrong. Try again.");
  });

  it("a call that never reached the server is not a timeout", async () => {
    const offline = new TypeError("fetch failed");
    fails(offline);
    const error = await thrown(api("/api/v1/invites", { body: {}, schema: z.unknown() }));
    expect(error).toBe(offline);
    expect(messageOf(error)).toBe("Something went wrong. Try again.");
  });
});

describe("messageOf", () => {
  it("a sign in limit says to wait; an invite limit keeps its own words", () => {
    expect(messageOf(new ApiFailure(429, "HTTP_429", "x"))).toBe(
      "Too many attempts. Wait a few minutes and try again.",
    );
    expect(messageOf(new ApiFailure(429, "TOO_MANY_INVITES", "Try again in an hour."))).toBe(
      "Try again in an hour.",
    );
  });
});
