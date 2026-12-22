import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readCookie,
  selectedClientId,
  switcherState,
  switcherView,
  writeClientCookie,
  writeCookie,
  type MeContext,
} from "./context";

const c = (id: string, name: string) => ({ id, code: id.toUpperCase(), name });
const w = (id: string, name: string) => ({ id, code: id.toUpperCase(), name });
const ctx = (clients: MeContext["clients"], warehouses: MeContext["warehouses"] = []) => ({
  clients,
  warehouses,
  clientsTruncated: false,
});

describe("selectedClientId (spec 0008 AC-18, AC-19)", () => {
  it("accepts only an id in the caller's list", () => {
    const list = [c("a", "Acme"), c("b", "Bolt")];
    expect(selectedClientId(list, "b")).toBe("b");
    expect(selectedClientId(list, "other-org-client")).toBeNull();
    expect(selectedClientId(list, "")).toBeNull();
    expect(selectedClientId(list, null)).toBeNull();
    expect(selectedClientId([], "a")).toBeNull();
  });
});

describe("switcherState", () => {
  const context = ctx([c("a", "Acme"), c("b", "Bolt")]);

  it("keeps the clients when a refresh fails", () => {
    expect(switcherState({ data: context, isError: true }, "b")).toEqual({
      kind: "ready",
      context,
      selectedId: "b",
    });
  });

  it("is loading before the first answer and failed when there is none", () => {
    expect(switcherState({ data: undefined, isError: false }, null)).toEqual({ kind: "loading" });
    expect(switcherState({ data: undefined, isError: true }, null)).toEqual({ kind: "failed" });
  });
});

describe("switcherView (spec 0008 AC-18, AC-23)", () => {
  it("says All clients with a menu for two or more and no pick", () => {
    const v = switcherView({
      kind: "ready",
      context: ctx([c("a", "Acme"), c("b", "bolt")]),
      selectedId: null,
    });
    expect(v).toEqual({ label: "All clients", tile: null, menu: true, warehouse: null });
  });

  it("names the picked client with its letter", () => {
    const v = switcherView({
      kind: "ready",
      context: ctx([c("a", "Acme"), c("b", "bolt")]),
      selectedId: "b",
    });
    expect(v).toMatchObject({ label: "bolt", tile: "B", menu: true });
  });

  it("names the lone client with no menu, even with a stale pick", () => {
    const v = switcherView({ kind: "ready", context: ctx([c("a", "Acme")]), selectedId: null });
    expect(v).toMatchObject({ label: "Acme", tile: "A", menu: false });
  });

  it("says No clients yet when the list is empty", () => {
    expect(switcherView({ kind: "ready", context: ctx([]), selectedId: null }).label).toBe(
      "No clients yet",
    );
  });

  it("shows the warehouse only when there is exactly one", () => {
    const one = switcherView({
      kind: "ready",
      context: ctx([c("a", "Acme")], [w("w1", "Main")]),
      selectedId: null,
    });
    expect(one.warehouse).toBe("Main");
    const two = switcherView({
      kind: "ready",
      context: ctx([c("a", "Acme")], [w("w1", "Main"), w("w2", "East")]),
      selectedId: null,
    });
    expect(two.warehouse).toBeNull();
  });

  it("says Clients unavailable when the call failed", () => {
    expect(switcherView({ kind: "failed" }).label).toBe("Clients unavailable");
  });
});

describe("cookie helpers (spec 0008 data model)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const jar = (cookie: string, protocol = "http:") => {
    const doc = { cookie };
    vi.stubGlobal("document", doc);
    vi.stubGlobal("location", { protocol });
    return doc;
  };

  it("reads one cookie and decodes it", () => {
    jar("a=1; pns_client=abc%20d; b=2");
    expect(readCookie("pns_client")).toBe("abc d");
    expect(readCookie("missing")).toBeNull();
  });

  it("a malformed value is no selection, not an error", () => {
    jar("pns_client=%E0%A4%A");
    expect(readCookie("pns_client")).toBeNull();
  });

  it("writes Path=/, SameSite=Lax and one year; Secure only on https", () => {
    const doc = jar("");
    writeClientCookie("id-1");
    expect(doc.cookie).toBe("pns_client=id-1; path=/; max-age=31536000; samesite=lax");
    jar("", "https:");
    writeCookie("pns_sidebar", "rail");
    expect((document as { cookie: string }).cookie).toBe(
      "pns_sidebar=rail; path=/; max-age=31536000; samesite=lax; secure",
    );
  });

  it("null deletes", () => {
    const doc = jar("pns_client=x");
    writeClientCookie(null);
    expect(doc.cookie).toBe("pns_client=; path=/; max-age=0; samesite=lax");
  });
});
