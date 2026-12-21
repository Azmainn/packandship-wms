import { describe, expect, it } from "vitest";
import { selectedClientId, switcherView, type MeContext } from "./context";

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
