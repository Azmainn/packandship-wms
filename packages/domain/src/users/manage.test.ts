import { describe, expect, it } from "vitest";
import { ROLES, type Role } from "../policy";
import {
  type ManagedUser,
  mayChangeUsers,
  refuseUserCommand,
  type UserCommand,
  type UserManager,
} from ".";

const admin: UserManager = { id: "me", role: "admin", clientIds: "all", archivedClientIds: [] };
const clientAdmin: UserManager = {
  id: "me",
  role: "client_admin",
  clientIds: ["c1", "c2"],
  archivedClientIds: ["old"],
};
const person = (over: Partial<ManagedUser> = {}): ManagedUser => ({
  id: "them",
  role: "client_viewer",
  status: "active",
  clientIds: ["c1"],
  warehouseIds: [],
  ...over,
});
const staff = (role: Role, over: Partial<ManagedUser> = {}) =>
  person({ role, clientIds: [], ...over });
const off: UserCommand = { type: "deactivate" };
const on: UserCommand = { type: "reactivate" };
const change = (
  role: Role,
  clientIds: string[] = [],
  warehouseIds: string[] = [],
): UserCommand => ({
  type: "change",
  role,
  grant: { clientIds, warehouseIds },
});
const code = (c: UserCommand, a: UserManager, t: ManagedUser | undefined, admins = 2) =>
  refuseUserCommand(c, a, t, admins)?.code ?? null;

describe("who manages users (spec 0024)", () => {
  it("AC-11: a role without users.manage does nothing, also to someone in its reach", () => {
    for (const role of ROLES) {
      if (role === "admin" || role === "client_admin") continue;
      for (const c of [off, on, change("operator", [], ["w"])])
        expect(code(c, { ...admin, role }, person()), role).toBe("NOT_ALLOWED");
    }
  });

  it("AC-7: only staff change a role or access, and a client admin hears it before anything else", () => {
    expect(ROLES.filter(mayChangeUsers)).toEqual(["admin"]);
    expect(code(change("client_viewer", ["c1"]), clientAdmin, person())).toBe("NOT_ALLOWED");
    expect(code(change("client_viewer", ["c1"]), clientAdmin, undefined)).toBe("NOT_ALLOWED");
  });

  it("AC-7: a client admin reaches client users whose every client is theirs", () => {
    const seen: [string, ManagedUser][] = [
      ["one client", person()],
      ["both clients", person({ clientIds: ["c1", "c2"] })],
      ["another client admin", person({ role: "client_admin" })],
      ["next to an archived client of the caller", person({ clientIds: ["c1", "old"] })],
    ];
    for (const [name, t] of seen) expect(code(off, clientAdmin, t), name).toBeNull();
    const hidden: [string, ManagedUser | undefined][] = [
      ["missing", undefined],
      ["another client", person({ clientIds: ["c9"] })],
      ["one of theirs and another client", person({ clientIds: ["c1", "c9"] })],
      ["only the archived client", person({ clientIds: ["old"] })],
      ["no client left", person({ clientIds: [] })],
      ["a warehouse next to a client", person({ warehouseIds: ["w"] })],
      ["staff", staff("operator", { warehouseIds: ["w"] })],
      ["an admin", staff("admin")],
      ["staff that somehow holds a client", staff("operator", { clientIds: ["c1"] })],
    ];
    for (const [name, t] of hidden)
      for (const c of [off, on]) expect(code(c, clientAdmin, t), name).toBe("NOT_FOUND");
  });

  it("a caller with no client in scope reaches nobody", () => {
    expect(code(off, { ...clientAdmin, clientIds: [] }, person({ clientIds: ["old"] }))).toBe(
      "NOT_FOUND",
    );
    expect(code(off, { ...clientAdmin, clientIds: [] }, person({ clientIds: [] }))).toBe(
      "NOT_FOUND",
    );
  });

  it("AC-4: each status takes only its own command; an invite is revoked, an archived one is gone", () => {
    const commands = [off, on, change("client_viewer", ["c1"])];
    const answers = (status: ManagedUser["status"]) =>
      commands.map((c) => code(c, admin, person({ status })));
    expect(answers("active")).toEqual([null, "USER_NOT_DISABLED", null]);
    expect(answers("disabled")).toEqual(["USER_NOT_ACTIVE", null, null]);
    expect(answers("invited")).toEqual(["USER_NOT_ACTIVE", "USER_NOT_ACTIVE", "USER_NOT_ACTIVE"]);
    expect(answers("archived")).toEqual(["NOT_FOUND", "NOT_FOUND", "NOT_FOUND"]);
  });

  it("AC-6: nobody touches themselves", () => {
    const me = staff("admin", { id: "me" });
    for (const c of [off, on, change("admin")])
      expect(code(c, admin, me)).toBe("CANNOT_CHANGE_SELF");
    expect(code(off, clientAdmin, person({ id: "me", role: "client_admin" }))).toBe(
      "CANNOT_CHANGE_SELF",
    );
  });

  it("AC-6: the last active admin keeps the role and the access", () => {
    const other = staff("admin");
    expect(code(off, admin, other, 1)).toBe("LAST_ADMIN");
    expect(code(change("finance"), admin, other, 1)).toBe("LAST_ADMIN");
    expect(code(change("admin"), admin, other, 1)).toBeNull();
    expect(code(off, admin, other, 2)).toBeNull();
    // One that is already off, or no admin, takes no admin away.
    expect(code(change("finance"), admin, { ...other, status: "disabled" }, 1)).toBeNull();
    expect(code(off, admin, staff("finance"), 1)).toBeNull();
  });

  it("AC-5: a role stays in its kind, warehouse roles counting as staff", () => {
    const grants: Record<Role, [string[], string[]]> = {
      admin: [[], []],
      finance: [[], []],
      supervisor: [[], ["w"]],
      operator: [[], ["w"]],
      client_admin: [["c1"], []],
      client_viewer: [["c1"], []],
    };
    const isClient = (r: Role) => r.startsWith("client_");
    for (const from of ROLES)
      for (const to of ROLES) {
        const t = isClient(from) ? person({ role: from }) : staff(from);
        expect(code(change(to, ...grants[to]), admin, t), `${from} to ${to}`).toBe(
          isClient(from) === isClient(to) ? null : "ROLE_KIND_CHANGE",
        );
      }
  });

  it("AC-5: the scopes must fit the role, naming the field", () => {
    const refused = (c: UserCommand, t: ManagedUser) => refuseUserCommand(c, admin, t, 2);
    const invalid = (field: string) => ({ code: "SCOPE_INVALID", field });
    expect(refused(change("finance", ["c1"]), staff("operator"))).toEqual(invalid("clientIds"));
    expect(refused(change("finance", [], ["w"]), staff("operator"))).toEqual(
      invalid("warehouseIds"),
    );
    expect(refused(change("operator"), staff("finance"))).toEqual(invalid("warehouseIds"));
    expect(refused(change("operator", ["c1"], ["w"]), staff("finance"))).toEqual(
      invalid("clientIds"),
    );
    expect(refused(change("client_admin"), person())).toEqual(invalid("clientIds"));
    expect(refused(change("client_admin", ["c1"], ["w"]), person())).toEqual(
      invalid("warehouseIds"),
    );
  });
});
