import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { signOut } from "./sign-out";

const replace = vi.fn();
const page = { cookie: "" };

beforeEach(() => {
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
