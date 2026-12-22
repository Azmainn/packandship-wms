import { ROLES, permissionsFor, type Role } from "@pns/domain";
import { describe, expect, it } from "vitest";
import { NAV, activeNav, navFor, placeholderText, roleLabel } from "./nav";

// Spec 0008 AC-15: the whole role matrix, pinned from permissionsFor(role).
const MATRIX: Record<Role, string[]> = {
  admin: [
    "Overview",
    "Orders",
    "Dispatch",
    "Inventory",
    "Warehouse",
    "Shipments",
    "Returns",
    "Store management",
    "User management",
    "Billing",
    "Reports",
    "Settings",
  ],
  finance: ["Overview", "Orders", "Inventory", "Billing", "Reports", "Settings"],
  supervisor: [
    "Overview",
    "Orders",
    "Dispatch",
    "Inventory",
    "Warehouse",
    "Shipments",
    "Returns",
    "Reports",
    "Settings",
  ],
  operator: [
    "Overview",
    "Orders",
    "Dispatch",
    "Inventory",
    "Warehouse",
    "Shipments",
    "Returns",
    "Settings",
  ],
  client_admin: [
    "Overview",
    "Orders",
    "Inventory",
    "Returns",
    "User management",
    "Billing",
    "Reports",
    "Settings",
  ],
  client_viewer: ["Overview", "Orders", "Inventory", "Billing", "Reports", "Settings"],
};

describe("nav (spec 0008 AC-15 to AC-17)", () => {
  it.each(ROLES)("%s sees exactly its items, in order", (role) => {
    expect(navFor(permissionsFor(role)).map((i) => i.label)).toEqual(MATRIX[role]);
  });

  it("has the twelve items in the fixed order", () => {
    expect(NAV.map((i) => i.label)).toEqual(MATRIX.admin);
  });

  it("shows nothing for no permissions or unknown ones", () => {
    expect(navFor([])).toEqual([]);
    expect(navFor(["nope.read"])).toEqual([]);
  });

  it("picks the longest matching route, and Overview only on /", () => {
    const all = navFor(permissionsFor("admin"));
    expect(activeNav("/", all)).toBe("overview");
    expect(activeNav("/users", all)).toBe("users");
    expect(activeNav("/users/invites", all)).toBe("users");
    expect(activeNav("/orders/123", all)).toBe("orders");
    expect(activeNav("/ordersx", all)).toBeNull();
    expect(activeNav("/design-system", all)).toBeNull();
  });

  it("gives every unbuilt item a phase sentence", () => {
    const unbuilt = NAV.filter((i) => i.phase).map((i) => i.label);
    expect(unbuilt).toEqual([
      "Orders",
      "Dispatch",
      "Inventory",
      "Warehouse",
      "Shipments",
      "Returns",
      "Store management",
      "Billing",
      "Reports",
    ]);
    expect(placeholderText("Phase 1: OMS core")).toBe(
      "This screen is not built yet. It arrives in Phase 1: OMS core.",
    );
  });

  it("labels roles for display and shows an unknown role as is", () => {
    expect(roleLabel("client_admin")).toBe("Client admin");
    expect(roleLabel("auditor")).toBe("auditor");
  });
});
