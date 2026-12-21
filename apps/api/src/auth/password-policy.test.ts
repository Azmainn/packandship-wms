import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { PasswordPolicy } from "./password-policy";

const sha1 = (p: string) => createHash("sha1").update(p).digest("hex").toUpperCase();

function rangeFor(password: string, count: number) {
  const h = sha1(password);
  return vi.fn().mockResolvedValue(
    new Response(`0000000000000000000000000000000000A:3\r\n${h.slice(5)}:${count}\r\n`, {
      status: 200,
    }),
  );
}

describe("PasswordPolicy (AC-9)", () => {
  it("refuses short and long passwords before any lookup", async () => {
    const fetch = vi.fn();
    const p = new PasswordPolicy({ fetch });
    expect(await p.check("a".repeat(11))).toBe("too_short");
    expect(await p.check("a".repeat(129))).toBe("too_long");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a breached password and sends only the 5 character prefix, padded", async () => {
    const fetch = rangeFor("password1234", 12);
    expect(await new PasswordPolicy({ fetch }).check("password1234")).toBe("breached");
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${sha1("password1234").slice(0, 5)}`);
    expect(url).not.toContain(sha1("password1234").slice(5));
    expect((init.headers as Record<string, string>)["add-padding"]).toBe("true");
  });

  it("a padding row (count 0) is not a breach; a count of 1 is", async () => {
    const pw = "a long and unusual passphrase";
    expect(await new PasswordPolicy({ fetch: rangeFor(pw, 0) }).check(pw)).toBeNull();
    expect(await new PasswordPolicy({ fetch: rangeFor(pw, 1) }).check(pw)).toBe("breached");
  });

  it("fails open when the service is down or slow, and says so", async () => {
    const onUnavailable = vi.fn();
    const down = vi.fn().mockRejectedValue(new Error("timeout"));
    const p = new PasswordPolicy({ fetch: down, onUnavailable });
    expect(await p.check("a long and unusual passphrase")).toBeNull();
    expect(onUnavailable).toHaveBeenCalledOnce();
    const err500 = vi.fn().mockResolvedValue(new Response("", { status: 503 }));
    expect(await new PasswordPolicy({ fetch: err500 }).check("another long passphrase")).toBeNull();
  });
});
