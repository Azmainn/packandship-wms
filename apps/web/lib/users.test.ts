import type { InviteOptions, User } from "@pns/shared/users";
import { describe, expect, it } from "vitest";
import {
  currentPicks,
  readUserChange,
  rolesFor,
  unlistedClients,
  userActions,
  userStatusLabel,
} from "./users";

const user = (over: Partial<User> = {}): User => ({
  id: "them",
  name: "Sam",
  email: "sam@example.com",
  role: "client_viewer",
  status: "active",
  mfaEnabled: false,
  clientIds: ["c1"],
  warehouseIds: [],
  ...over,
});
const named = (id: string) => ({ id, code: id.toUpperCase(), name: id });
const options: InviteOptions = {
  clients: [named("c1"), named("c2")],
  warehouses: [named("w1"), named("w2")],
};
const admin = { id: "me", canManage: true, canEdit: true };
const clientAdmin = { id: "me", canManage: true, canEdit: false };

describe("the row menu of a person (spec 0024 AC-10)", () => {
  it("offers what the status allows, and editing only to who may", () => {
    expect(userActions(user(), admin)).toEqual(["edit", "deactivate"]);
    expect(userActions(user({ status: "disabled" }), admin)).toEqual(["edit", "reactivate"]);
    expect(userActions(user(), clientAdmin)).toEqual(["deactivate"]);
    expect(userActions(user({ status: "disabled" }), clientAdmin)).toEqual(["reactivate"]);
  });

  it("offers nothing on yourself, an invited or an archived person, or without the permission", () => {
    expect(userActions(user({ id: "me" }), admin)).toEqual([]);
    for (const status of ["invited", "archived"] as const)
      expect(userActions(user({ status }), admin)).toEqual([]);
    expect(userActions(user(), { ...admin, canManage: false })).toEqual([]);
  });

  it("does not offer editing when the answer holds no access to start from", () => {
    const { clientIds: _, warehouseIds: __, ...bare } = user();
    expect(userActions(bare, admin)).toEqual(["deactivate"]);
  });

  it("calls a disabled person deactivated", () => {
    expect((["invited", "active", "disabled", "archived"] as const).map(userStatusLabel)).toEqual([
      "invited",
      "active",
      "deactivated",
      "archived",
    ]);
  });
});

describe("editing role and access (spec 0024 AC-5, AC-10)", () => {
  it("offers only roles of the same kind", () => {
    const staff = ["admin", "finance", "supervisor", "operator"];
    expect(rolesFor("operator")).toEqual(staff);
    expect(rolesFor("admin")).toEqual(staff);
    expect(rolesFor("client_viewer")).toEqual(["client_admin", "client_viewer"]);
  });

  it("opens with what the person has, and an untouched save changes nothing", () => {
    const u = user({ clientIds: ["c1", "c2"] });
    expect([...currentPicks(u)]).toEqual(["c1", "c2"]);
    expect(readUserChange(u, u.role, currentPicks(u), options)).toEqual({
      ok: true,
      body: { role: "client_viewer", clientIds: ["c1", "c2"], warehouseIds: [] },
      changed: false,
    });
  });

  it("sends the whole access: more, fewer, another role", () => {
    const read = (role: User["role"], picks: string[], u = user()) => {
      const r = readUserChange(u, role, new Set(picks), options);
      return r.ok ? [r.body, r.changed] : r.error;
    };
    expect(read("client_viewer", ["c1", "c2"])).toEqual([
      { role: "client_viewer", clientIds: ["c1", "c2"], warehouseIds: [] },
      true,
    ]);
    expect(read("client_admin", ["c1"])).toEqual([
      { role: "client_admin", clientIds: ["c1"], warehouseIds: [] },
      true,
    ]);
    const operator = user({ role: "operator", clientIds: [], warehouseIds: ["w1"] });
    expect(read("operator", ["w2"], operator)).toEqual([
      { role: "operator", clientIds: [], warehouseIds: ["w2"] },
      true,
    ]);
    // Finance sees everything, so ticks left over from the old role are not sent.
    expect(read("finance", ["w1"], operator)).toEqual([
      { role: "finance", clientIds: [], warehouseIds: [] },
      true,
    ]);
    expect(read("client_viewer", [])).toBe("Choose at least one client.");
    expect(read("operator", ["c1"], operator)).toBe("Choose at least one warehouse.");
  });

  it("leaves an archived client out, which is a change by itself", () => {
    const u = user({ clientIds: ["c1", "gone"] });
    expect(unlistedClients(u, options)).toEqual({ archived: ["gone"], kept: [] });
    expect(readUserChange(u, u.role, currentPicks(u), options)).toEqual({
      ok: true,
      body: { role: "client_viewer", clientIds: ["c1"], warehouseIds: [] },
      changed: true,
    });
    const only = user({ clientIds: ["gone"] });
    expect(readUserChange(only, only.role, currentPicks(only), options).ok).toBe(false);
  });

  it("keeps a client it can't name when the list of choices is full", () => {
    const full = {
      ...options,
      clients: [named("c1"), ...Array.from({ length: 499 }, (_, i) => named(`x${i}`))],
    };
    const u = user({ clientIds: ["c1", "far"] });
    expect(unlistedClients(u, full)).toEqual({ archived: [], kept: ["far"] });
    expect(readUserChange(u, u.role, currentPicks(u), full)).toMatchObject({
      body: { clientIds: ["c1", "far"] },
      changed: false,
    });
  });
});
