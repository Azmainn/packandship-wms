import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addressKey, readCloudflareHeader } from "./client-address";

describe("the visitor's address (spec 0012)", () => {
  it.each(["203.0.113.7", " 203.0.113.7 ", "2001:db8::1", "::ffff:203.0.113.7"])(
    "AC-1: takes one valid address: %j",
    (value) => {
      expect(readCloudflareHeader(value)).toEqual({ address: value.trim() });
    },
  );

  it.each([undefined, "", "  "])("AC-2: %j is missing", (value) => {
    expect(readCloudflareHeader(value)).toEqual({ reason: "missing" });
  });

  it.each([
    "203.0.113.7, 203.0.113.8",
    "203.0.113.7,",
    "203.0.113.7:443",
    "[2001:db8::1]",
    "fe80::1%eth0",
    "203.0.113",
    "localhost",
  ])("AC-2: %j is invalid", (value) => {
    expect(readCloudflareHeader(value)).toEqual({ reason: "invalid" });
  });

  it("AC-7: IPv6 counts by /64, IPv4 mapped as IPv4", () => {
    expect(addressKey("2001:db8:1:2::1")).toBe(addressKey("2001:DB8:1:2:ffff::9"));
    expect(addressKey("2001:db8:1:2::1")).not.toBe(addressKey("2001:db8:1:3::1"));
    expect(addressKey("::ffff:198.51.100.9")).toBe("198.51.100.9");
    // Better Auth makes a key of the key it is given: that must not change it.
    expect(addressKey(addressKey("2001:db8:1:2::1"))).toBe(addressKey("2001:db8:1:2::1"));
  });

  it("AC-6: nothing else in the API reads a request's address", () => {
    const src = path.join(__dirname, "..");
    const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".test.ts"),
    );
    const readers = files.filter((f) =>
      /\.ips?\b|\["ips?"\]|\bips?\b[^;]*\} = req|\bremoteAddress\b|"(cf-connecting-ip|true-client-ip|x-forwarded-for|x-real-ip)"/.test(
        readFileSync(path.join(src, f), "utf8"),
      ),
    );
    expect(readers).toEqual([path.join("auth", "client-address.ts")]);
  });
});
