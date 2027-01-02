import { describe, expect, it } from "vitest";
import { ApiFailure } from "./api";
import {
  channelActions,
  connectionProblem,
  isShopPage,
  keysErrors,
  mappingsUrl,
  noMappings,
  readingLine,
  readKeys,
  returnAddressOf,
  returnProblem,
  waitingText,
} from "./store-connection";

// Spec 0022: the pure parts of a store's connection and of its product matching.
const read = (over: object) => ({
  status: "done" as const,
  startedAt: "2026-12-28T10:00:00Z",
  finishedAt: "2026-12-28T10:01:00Z",
  seen: 3,
  errorCode: null,
  ...over,
});

describe("channelActions", () => {
  const admin = { connect: true, match: true };
  const supervisor = { connect: false, match: true };
  it.each([
    ["shopify", "disconnected", ["connect"], []],
    ["shopify", "active", ["products", "orders", "disconnect"], ["products"]],
    ["shopify", "paused", ["products", "orders", "disconnect"], ["products"]],
    ["shopify", "archived", [], []],
    ["manual", "active", [], []],
  ] as const)("%s, %s", (channel, status, admins, supervisors) => {
    expect(channelActions({ channel, status }, admin)).toEqual(admins);
    expect(channelActions({ channel, status }, supervisor)).toEqual(supervisors);
    expect(channelActions({ channel, status }, { connect: false, match: false })).toEqual([]);
  });
});

describe("the keys", () => {
  it("are read without the spaces around them, or named when one is missing", () => {
    expect(readKeys({ appClientId: " id ", appClientSecret: "secret" })).toEqual({
      ok: true,
      body: { appClientId: "id", appClientSecret: "secret" },
    });
    const empty = readKeys({ appClientId: "", appClientSecret: "two words" });
    expect(empty.ok ? [] : Object.keys(empty.errors)).toEqual(["appClientId", "appClientSecret"]);
  });

  it("a refusal shows at its field, else on the form", () => {
    const refusal = new ApiFailure(422, "VALIDATION_FAILED", "x", {
      issues: [{ path: "appClientSecret", code: "invalid" }],
    });
    expect(Object.keys(keysErrors(refusal))).toEqual(["appClientSecret"]);
    expect(keysErrors(new ApiFailure(409, "STORE_NOT_DISCONNECTED", "Only a store"))).toEqual({
      form: "Only a store",
    });
  });

  it("the next page must be one of this very shop", () => {
    const shop = "made-up.myshopify.com";
    expect(isShopPage(`https://${shop}/admin/oauth/authorize?x=1`, shop)).toBe(true);
    for (const address of [
      `http://${shop}/admin`,
      "https://other.myshopify.com/admin",
      `https://${shop}.example.com/`,
      `https://${shop}@example.com/`,
      "javascript:alert(1)",
      "",
    ]) {
      expect(isShopPage(address, shop), address).toBe(false);
    }
    expect(isShopPage(`https://${shop}/`, null)).toBe(false);
    expect(returnAddressOf("https://app.test")).toBe(
      "https://app.test/api/v1/channels/shopify/callback",
    );
  });
});

describe("connectionProblem", () => {
  const says = (lastErrorCode: string | null, missingScopes: string[] = [], connected = false) =>
    connectionProblem({ connected, lastErrorCode, missingScopes });
  it("names the missing access (AC-9)", () => {
    expect(says("SCOPES_MISSING", ["read_orders"])).toContain("Access is missing: Orders.");
    expect(says("SCOPES_MISSING", ["read_orders", "read_products"])).toContain(
      "Orders and Products",
    );
  });
  it("says what to do for every other reason, never the bare code", () => {
    for (const code of ["CODE_REFUSED", "TOKEN_REFUSED", "BLOCKED", "UNAVAILABLE", "BAD_ANSWER"]) {
      expect(says(code)).toMatch(/[Cc]onnect/);
      expect(says(code)).not.toContain(code);
    }
  });
  it("a refused return has a line for every reason, never the bare code (AC-9)", () => {
    const reasons = [
      "STATE_EXPIRED",
      "STATE_INVALID",
      "SHOP_MISMATCH",
      "SIGNATURE_INVALID",
      "STORE_CHANGED",
      "QUERY_INVALID",
      "<b>made up</b>",
    ];
    for (const reason of reasons) {
      expect(returnProblem(reason)).toMatch(/[Cc]onnect/);
      expect(returnProblem(reason)).not.toContain(reason);
    }
    expect(returnProblem("STATE_EXPIRED")).toContain("10 minutes");
  });
  it("is silent when nothing went wrong or it works", () => {
    expect(says(null)).toBeNull();
    expect(says("TOKEN_REFUSED", [], true)).toBeNull();
  });
});

describe("the products of a store", () => {
  it("asks for one page of one state", () => {
    expect(mappingsUrl("c", "s", "unmatched", null)).toBe(
      "/api/v1/clients/c/stores/s/mappings?state=unmatched",
    );
    expect(mappingsUrl("c", "s", "all", "a=")).toBe(
      "/api/v1/clients/c/stores/s/mappings?state=all&cursor=a%3D",
    );
  });
  it("says how the last reading went, and why a list is empty", () => {
    expect(readingLine(null)).toContain("not read yet");
    expect(readingLine(read({ status: "running", finishedAt: null }))).toContain("Reading");
    expect(readingLine(read({ status: "failed" }))).toContain("failed");
    expect(readingLine(read({ status: "failed", errorCode: "BLOCKED" }))).toContain("allowed IP");
    expect([readingLine(read({ seen: 1 })), readingLine(read({}))]).toEqual([
      "1 product read.",
      "3 products read.",
    ]);
    expect(noMappings("unmatched", read({}))).toBe("Every product of the store is matched.");
    expect(noMappings("all", read({ seen: 0 }))).toBe("The store has no products.");
    expect(noMappings("unmatched", null)).toBe("Nothing to match yet.");
    expect(noMappings("all", read({ status: "running" }))).toContain("as they are read");
  });
  it("counts the orders that wait", () => {
    expect([0, 1, 2].map((neededByOrders) => waitingText({ neededByOrders }))).toEqual([
      null,
      "1 open order waits for this",
      "2 open orders wait for this",
    ]);
  });
});
