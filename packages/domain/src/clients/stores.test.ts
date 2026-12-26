import { describe, expect, it } from "vitest";
import {
  nextStoreStatus,
  normalizeShopDomain,
  STORE_COMMANDS,
  STORE_STATUSES,
  storeCommandsFrom,
  storeCreateInputSchema,
  storeRenameInputSchema,
  type StoreStatus,
} from "./stores";

// The whole table of spec 0015, "State transitions": null is refused.
const TABLE: Record<StoreStatus, Record<(typeof STORE_COMMANDS)[number], StoreStatus | null>> = {
  active: { pause: "paused", resume: null, archive: "archived", restore: null },
  paused: { pause: null, resume: "active", archive: "archived", restore: null },
  disconnected: { pause: null, resume: null, archive: "archived", restore: null },
  archived: { pause: null, resume: null, archive: null, restore: "disconnected" },
};

describe("store status moves (spec 0015 AC-11)", () => {
  it("every command from every status", () => {
    for (const from of STORE_STATUSES) {
      for (const command of STORE_COMMANDS) {
        expect(nextStoreStatus(command, from), `${command} from ${from}`).toBe(
          TABLE[from][command],
        );
      }
    }
  });

  it("lists what a store takes; the manual store takes nothing", () => {
    const offered = (status: StoreStatus) => storeCommandsFrom({ channel: "shopify", status });
    expect(offered("active")).toEqual(["pause", "archive"]);
    expect(offered("paused")).toEqual(["resume", "archive"]);
    expect(offered("disconnected")).toEqual(["archive"]);
    expect(offered("archived")).toEqual(["restore"]);
    for (const status of STORE_STATUSES) {
      expect(storeCommandsFrom({ channel: "manual", status })).toEqual([]);
    }
  });
});

describe("adding a store (spec 0015 AC-10)", () => {
  const body = { channel: "shopify", name: " Acme shop ", shopDomain: "acme.myshopify.com" };
  const pathsOf = (input: unknown) => {
    const parsed = storeCreateInputSchema.safeParse(input);
    return parsed.success ? null : parsed.error.issues.map((i) => i.path.join("."));
  };

  it("takes an address as pasted and keeps its domain", () => {
    expect(
      storeCreateInputSchema.parse({
        ...body,
        shopDomain: " https://Acme-Tees.myshopify.com/admin?x=1 ",
      }),
    ).toEqual({ channel: "shopify", name: "Acme shop", shopDomain: "acme-tees.myshopify.com" });
    expect(normalizeShopDomain("HTTP://a.myshopify.com/\nx/y")).toBe("a.myshopify.com");
  });

  it("refuses any other domain, naming the field", () => {
    for (const shopDomain of [
      "",
      "acme.com",
      "acme",
      "-a.myshopify.com",
      ".myshopify.com",
      "a.myshopify.com.evil.example",
      "a.b.myshopify.com",
      "evil.example/a.myshopify.com",
      "user@a.myshopify.com",
      "a.myshopify.com:443",
      "https://https://a.myshopify.com",
      "a_b.myshopify.com",
      "é.myshopify.com",
      "a.myshopify.com\n.evil",
      `${"a".repeat(87)}.myshopify.com`,
      5,
      null,
    ]) {
      expect(pathsOf({ ...body, shopDomain }), String(shopDomain)).toEqual(["shopDomain"]);
    }
    const longest = `${"a".repeat(86)}.myshopify.com`;
    expect(longest).toHaveLength(100);
    expect(pathsOf({ ...body, shopDomain: longest })).toBeNull();
  });

  it("names the channel when it is missing, unknown or the manual one", () => {
    for (const channel of [undefined, null, "manual", "amazon", "Shopify"]) {
      expect(pathsOf({ ...body, channel }), String(channel)).toEqual(["channel"]);
    }
  });

  it("is strict, and takes a name of 1 to 120 characters on one line", () => {
    for (const extra of [{ status: "active" }, { clientId: "x" }, { orgId: "x" }]) {
      expect(pathsOf({ ...body, ...extra })).toEqual([""]);
      expect(storeRenameInputSchema.safeParse({ name: "A", ...extra }).success).toBe(false);
    }
    for (const name of [undefined, "", "  ", "x".repeat(121), "two\nlines"]) {
      expect(pathsOf({ ...body, name })).toEqual(["name"]);
      expect(storeRenameInputSchema.safeParse({ name }).success).toBe(false);
    }
    expect(storeRenameInputSchema.parse({ name: ` ${"x".repeat(120)} ` }).name).toHaveLength(120);
  });
});
