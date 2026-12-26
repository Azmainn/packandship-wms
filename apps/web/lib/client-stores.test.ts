import { STORE_COMMANDS, STORE_STATUSES, storeCommandsFrom } from "@pns/domain";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout } from "./api";
import {
  EMPTY_STORE,
  readNewStore,
  readStoreName,
  STORE_ERRORS,
  storeActions,
  storeCommandLanded,
  storeErrors,
} from "./client-stores";

describe("storeActions: one menu per store (spec 0015 AC-15)", () => {
  it("matches the spec", () => {
    const of = (status: (typeof STORE_STATUSES)[number]) =>
      storeActions({ channel: "shopify", status });
    expect(of("active")).toEqual(["rename", "pause", "archive"]);
    expect(of("paused")).toEqual(["rename", "resume", "archive"]);
    expect(of("disconnected")).toEqual(["rename", "archive"]);
    expect(of("archived")).toEqual(["restore"]);
    expect(storeActions({ channel: "manual", status: "active" })).toEqual(["rename"]);
  });

  it("offers every command the domain allows, and no other", () => {
    for (const status of STORE_STATUSES) {
      const store = { channel: "shopify", status } as const;
      expect(storeActions(store).filter((a) => a !== "rename")).toEqual(storeCommandsFrom(store));
    }
  });
});

describe("the store forms", () => {
  it("send what the API takes, with the domain of a pasted address", () => {
    const draft = { ...EMPTY_STORE, name: " Acme ", shopDomain: "https://Acme.myshopify.com/x" };
    expect(readNewStore(draft)).toEqual({
      ok: true,
      body: { channel: "shopify", name: "Acme", shopDomain: "acme.myshopify.com" },
    });
    expect(readStoreName(" New ")).toEqual({ ok: true, body: { name: "New" } });
  });

  it("name every bad field before the call", () => {
    const { name, shopDomain } = STORE_ERRORS;
    expect(readNewStore(EMPTY_STORE)).toEqual({ ok: false, errors: { name, shopDomain } });
    expect(readNewStore({ ...EMPTY_STORE, name: "A", shopDomain: "acme.com" })).toEqual({
      ok: false,
      errors: { shopDomain },
    });
    expect(readStoreName(" ")).toEqual({ ok: false, errors: { name } });
  });
});

describe("a refused store save", () => {
  it("goes under the field it names", () => {
    const taken = (details: unknown) =>
      storeErrors(new ApiFailure(409, "SHOP_DOMAIN_TAKEN", "x", details)).shopDomain;
    expect(taken({ field: "shopDomain", sameClient: true })).toBe(
      "This shop is already on this client. Restore it from the list if it is archived.",
    );
    expect(taken({ field: "shopDomain", sameClient: false })).toBe(
      "This shop is already linked to another client.",
    );
    const invalid = new ApiFailure(422, "VALIDATION_FAILED", "Bad", {
      issues: [{ path: "shopDomain" }],
    });
    expect(storeErrors(invalid)).toEqual({ shopDomain: STORE_ERRORS.shopDomain });
  });

  it("else shows on the form, and never calls an unclear one a failure", () => {
    expect(storeErrors(new ApiFailure(409, "STORE_LIMIT_REACHED", "At most 100"))).toEqual({
      form: "At most 100",
    });
    for (const error of [new ApiTimeout(true), new TypeError("x"), new ApiFailure(500, "X", "y")]) {
      expect(storeErrors(error).form).toMatch(/^The store may not be saved\. /);
    }
  });

  it("knows a command that had landed after all", () => {
    const now = (status: string) => new ApiFailure(409, "STORE_STATUS_CONFLICT", "x", { status });
    for (const [command, status] of [
      ["pause", "paused"],
      ["resume", "active"],
      ["archive", "archived"],
      ["restore", "disconnected"],
    ] as const) {
      expect(storeCommandLanded(command, now(status))).toBe(true);
    }
    expect(STORE_COMMANDS).toHaveLength(4);
    expect(storeCommandLanded("pause", now("archived"))).toBe(false);
    expect(
      storeCommandLanded("pause", new ApiFailure(409, "OTHER", "x", { status: "paused" })),
    ).toBe(false);
  });
});
