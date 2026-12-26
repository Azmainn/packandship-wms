import { STORE_COMMANDS, STORE_STATUSES, storeCommandsFrom } from "@pns/domain";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout } from "./api";
import {
  archiveQuestion,
  EMPTY_STORE,
  hasStore,
  readNewStore,
  readStoreName,
  STORE_DONE,
  STORE_ERRORS,
  storeActions,
  storeActionsLabel,
  storeCommandLanded,
  storeErrors,
  storesInOrder,
  takenHere,
} from "./client-stores";
import { saveFailure } from "./clients";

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

it("lists the manual store first, archived ones last, and keeps the order in between", () => {
  const store = (id: string, status: (typeof STORE_STATUSES)[number], channel = "shopify") =>
    ({ id, status, channel: channel as "shopify" | "manual" }) as const;
  const given = [
    store("a", "archived"),
    store("b", "disconnected"),
    store("m", "active", "manual"),
    store("c", "archived"),
    store("d", "active"),
    store("e", "paused"),
  ];
  expect(storesInOrder(given).map((s) => s.id)).toEqual(["m", "b", "d", "e", "a", "c"]);
  expect(given[0]!.id).toBe("a");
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
    const { name, noName, shopDomain } = STORE_ERRORS;
    expect(noName).toBe("Enter a name.");
    const both = { ok: false, errors: { name: noName, shopDomain } };
    expect(readNewStore(EMPTY_STORE)).toEqual(both);
    expect(readNewStore({ ...EMPTY_STORE, name: "A", shopDomain: "acme.com" })).toEqual({
      ok: false,
      errors: { shopDomain },
    });
    expect(readStoreName(" ")).toEqual({ ok: false, errors: { name: noName } });
    for (const bad of ["x".repeat(121), "two\nlines"]) {
      expect(readStoreName(bad)).toEqual({ ok: false, errors: { name } });
      expect(readNewStore({ ...EMPTY_STORE, name: bad })).toMatchObject({ errors: { name } });
    }
  });
});

describe("a refused store save", () => {
  it("goes under the field it names", () => {
    const taken = new ApiFailure(409, "SHOP_DOMAIN_TAKEN", "The API's sentence");
    expect(storeErrors(taken)).toEqual({ shopDomain: "The API's sentence" });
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

  it("names the command that may not have gone through", () => {
    expect(saveFailure(new TypeError("x"), "store", STORE_DONE.pause)).toMatch(
      /^The store may not be paused\. /,
    );
    expect(saveFailure(new ApiFailure(403, "X", "Not allowed"), "store", STORE_DONE.archive)).toBe(
      "Store not archived. Not allowed",
    );
  });

  it("knows an add that had landed after all: this shop, this name, not archived", () => {
    const refusal = (sameClient: boolean) =>
      new ApiFailure(409, "SHOP_DOMAIN_TAKEN", "x", { field: "shopDomain", sameClient });
    expect([refusal(true), refusal(false), new TypeError("x")].map(takenHere)).toEqual([
      true,
      false,
      false,
    ]);
    const body = { name: "Acme", shopDomain: "acme.myshopify.com" };
    const store = {
      ...body,
      id: "x",
      channel: "shopify",
      status: "disconnected",
      lastSyncedAt: null,
    } as const;
    expect(hasStore({ stores: [store] }, body)).toBe(true);
    for (const other of [
      { status: "archived" },
      { name: "Other" },
      { shopDomain: "other.myshopify.com" },
    ] as const) {
      expect(hasStore({ stores: [{ ...store, ...other }] }, body)).toBe(false);
    }
  });

  it("an archive says connected again only for a store that was", () => {
    const at = "2026-12-20T10:00:00.000Z";
    const says = (status: "active" | "paused" | "disconnected", lastSyncedAt: string | null) =>
      archiveQuestion({ status, lastSyncedAt });
    expect(says("disconnected", null)).toMatch(/must be connected\.$/);
    for (const text of [says("active", null), says("paused", null), says("disconnected", at)]) {
      expect(text).toMatch(/must be connected again\.$/);
    }
  });

  it("two stores of one name have two labels", () => {
    expect(storeActionsLabel({ name: "Shop", shopDomain: "a.myshopify.com" })).toBe(
      "Actions for Shop, a.myshopify.com",
    );
    expect(storeActionsLabel({ name: "Shop", shopDomain: null })).toBe("Actions for Shop");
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
