import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const replace = vi.fn();
const page = { cookie: "" };
/** A module of its own each time: a page that leaves does so once. */
let signOut: () => Promise<void>;

beforeEach(async () => {
  vi.resetModules();
  ({ signOut } = await import("./sign-out"));
  replace.mockReset();
  page.cookie = "";
  vi.stubGlobal("window", { location: { replace } });
  vi.stubGlobal("document", page);
  vi.stubGlobal("location", { protocol: "https:" });
});
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["the server refuses", () => Promise.resolve(Response.json({}, { status: 500 }))],
  ["there is no connection", () => Promise.reject(new TypeError("fetch failed"))],
])("a sign out that fails because %s stays on the page and says so", async (_why, answer) => {
  vi.stubGlobal("fetch", answer);
  const error = vi.spyOn(toast, "error");
  await signOut();
  expect(error).toHaveBeenCalledExactlyOnceWith("Could not sign out. Try again.");
  expect(replace).not.toHaveBeenCalled();
  expect(page.cookie).toBe(""); // the client pick stays too
  error.mockRestore();
});

describe("a page that was drawn for someone", () => {
  const cookies = { cookie: "", querySelector: () => ({ getAttribute: () => "person-1" }) };
  beforeEach(() => {
    vi.stubGlobal("document", cookies);
    vi.stubGlobal("window", {
      location: { replace, pathname: "/orders" },
      sessionStorage: { setItem: vi.fn() },
    });
  });
  /** What `/me` answers, and every path that is asked. */
  const answers = (me: () => Promise<Response>) => {
    const send = vi.fn((path: string) =>
      path === "/api/v1/me" ? me() : Promise.resolve(Response.json({})),
    );
    vi.stubGlobal("fetch", send);
    return () => send.mock.calls.map(([path]) => path);
  };

  it("does not sign out someone else who signed in meanwhile, asked twice at once", async () => {
    const asked = answers(() => Promise.resolve(Response.json({ id: "person-2" })));
    await Promise.all([signOut(), signOut()]);
    expect(asked()).toEqual(["/api/v1/me", "/api/v1/me"]);
    expect(replace).toHaveBeenCalledExactlyOnceWith("/orders");
  });

  it("a question that the leaving page cuts off is no reason to sign out", async () => {
    let first = true;
    const asked = answers(() => {
      if (!first) return Promise.reject(new DOMException("aborted", "AbortError"));
      first = false;
      return Promise.resolve(Response.json({ id: "person-2" }));
    });
    await Promise.all([signOut(), signOut()]);
    expect(asked()).not.toContain("/api/auth/sign-out");
  });

  it("nor is not knowing who it is", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    const asked = answers(() => Promise.resolve(Response.json({}, { status: 500 })));
    await signOut();
    expect(asked()).toEqual(["/api/v1/me"]);
    expect(replace).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it.each([
    ["the same person", () => Response.json({ id: "person-1" })],
    ["nobody", () => Response.json({}, { status: 401 })],
  ])("signs out for %s", async (_who, me) => {
    const asked = answers(() => Promise.resolve(me()));
    await signOut();
    expect(asked()).toEqual(["/api/v1/me", "/api/auth/sign-out"]);
    expect(replace).toHaveBeenCalledExactlyOnceWith("/sign-in");
  });
});

it("a sign out the server confirms clears the client pick and opens sign in", async () => {
  const send = vi.fn(() => Promise.resolve(Response.json({ success: true })));
  vi.stubGlobal("fetch", send);
  await signOut();
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "/api/auth/sign-out",
    expect.objectContaining({ method: "POST" }),
  );
  expect(page.cookie).toMatch(/^pns_client=;/);
  expect(replace).toHaveBeenCalledExactlyOnceWith("/sign-in");
});
