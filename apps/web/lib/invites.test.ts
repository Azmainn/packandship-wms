import { ROLES, type Role } from "@pns/domain/browser";
import { describe, expect, it } from "vitest";
import { inviteLink, invitePrefill, inviteSelection, picksAfterRole } from "./invites";

const ID = "6f1c2a4e-8b3d-4c5e-9f60-7a8b9c0d1e2f";
const OTHER = "0b9a8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

describe("invite link and prefill (AC-9)", () => {
  it("links to the invite form with the client and Client admin", () => {
    expect(inviteLink(ID)).toBe(`/users/invites?clientId=${ID}&role=client_admin`);
  });

  const allowed = {
    roles: ROLES,
    clientIds: [ID, OTHER],
  };

  it("prefills when the client is an option and the role is offered", () => {
    expect(invitePrefill({ clientId: ID, role: "client_admin" }, allowed)).toEqual({
      role: "client_admin",
      clientId: ID,
    });
    expect(invitePrefill({ clientId: OTHER, role: "client_viewer" }, allowed)).toEqual({
      role: "client_viewer",
      clientId: OTHER,
    });
  });

  it("ignores a client not in the options, a junk id or a role not offered", () => {
    const outside = "11111111-2222-4333-8444-555555555555";
    expect(invitePrefill({ clientId: outside, role: "client_admin" }, allowed)).toBeNull();
    expect(invitePrefill({ clientId: "nope", role: "client_admin" }, allowed)).toBeNull();
    expect(invitePrefill({ clientId: null, role: "client_admin" }, allowed)).toBeNull();
    expect(invitePrefill({ clientId: ID, role: null }, allowed)).toBeNull();
    expect(invitePrefill({ clientId: ID, role: "owner" }, allowed)).toBeNull();
    // A staff role takes no client.
    expect(invitePrefill({ clientId: ID, role: "admin" }, allowed)).toBeNull();
    // A client admin's form offers client roles only.
    expect(
      invitePrefill(
        { clientId: ID, role: "client_admin" },
        { roles: ["client_viewer"], clientIds: [ID] },
      ),
    ).toBeNull();
  });
});

describe("inviteSelection and picksAfterRole (AC-9): the link's pick, then the person's", () => {
  const link: { role: Role; clientId: string } = { role: "client_admin", clientId: ID };
  const pick = (role: Role | null, picked: string[] | null, prefill: typeof link | null) => {
    const s = inviteSelection(
      { role, picked: picked && new Set(picked) },
      prefill,
      "client_viewer",
    );
    return [s.role, [...s.picked]];
  };

  it("opens with the default role, or with the link's client and role", () => {
    expect(pick(null, null, null)).toEqual(["client_viewer", []]);
    expect(pick(null, null, link)).toEqual(["client_admin", [ID]]);
  });

  it("keeps what the person chose over the link", () => {
    expect(pick(null, [], link)).toEqual(["client_admin", []]); // unticked, or after a send
    expect(pick(null, [ID, OTHER], link)).toEqual(["client_admin", [ID, OTHER]]);
    expect(pick("operator", [], link)).toEqual(["operator", []]);
    expect(pick("operator", null, link)).toEqual(["operator", []]);
  });

  it("keeps the ticks between the two client roles and clears them otherwise", () => {
    const picked = new Set([ID]);
    expect([...picksAfterRole("client_admin", "client_viewer", picked)]).toEqual([ID]);
    expect([...picksAfterRole("client_admin", "operator", picked)]).toEqual([]);
    expect([...picksAfterRole("supervisor", "operator", picked)]).toEqual([]);
    expect([...picksAfterRole("operator", "client_admin", picked)]).toEqual([]);
  });
});
