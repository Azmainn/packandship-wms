import { ROLES, type Role } from "@pns/domain/browser";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout } from "./api";
import {
  CODE_ERROR,
  CODE_TAKEN_ERROR,
  clientDetailSchema,
  clientIdParam,
  createErrors,
  draftAfter,
  draftErrors,
  drawerStateOf,
  EMPTY_DRAFT,
  invitePrefill,
  inviteLink,
  inviteSelection,
  isNotFound,
  NAME_ERROR,
  type NewClientDraft,
  picksAfterRole,
} from "./clients";

const ID = "6f1c2a4e-8b3d-4c5e-9f60-7a8b9c0d1e2f";
const OTHER = "0b9a8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

const type = (draft: NewClientDraft, field: "name" | "code", value: string) =>
  draftAfter(draft, { field, value });

describe("suggested code (spec 0009 AC-8)", () => {
  it("follows the name: ACMETE for Acme Tees", () => {
    let d = type(EMPTY_DRAFT, "name", "A");
    expect(d.code).toBe("");
    d = type(d, "name", "Acme Tees");
    expect(d).toEqual({ name: "Acme Tees", code: "ACMETE", codeEdited: false });
    d = type(d, "name", "Bolt");
    expect(d.code).toBe("BOLT");
  });

  it("stops following once the person types a code, which shows in capitals", () => {
    let d = type(EMPTY_DRAFT, "name", "Acme Tees");
    d = type(d, "code", "acme-1");
    expect(d).toEqual({ name: "Acme Tees", code: "ACME-1", codeEdited: true });
    d = type(d, "name", "Something else");
    expect(d.code).toBe("ACME-1");
    // Emptied by hand: still the person's own, the name does not refill it.
    d = type(d, "code", "");
    d = type(d, "name", "Zed Goods");
    expect(d.code).toBe("");
  });

  it("only ASCII letters become capitals as typed", () => {
    expect(type(EMPTY_DRAFT, "code", "ıd").code).toBe("ıD");
  });
});

describe("draftErrors: the API's own rule, before the call", () => {
  it("passes a good draft", () => {
    expect(draftErrors({ name: "Acme Tees", code: "ACMETE" })).toEqual({});
    expect(draftErrors({ name: "  Acme  ", code: " ab-1 " })).toEqual({});
  });

  it("names each bad field", () => {
    expect(draftErrors({ name: "", code: "A" })).toEqual({ name: NAME_ERROR, code: CODE_ERROR });
    expect(draftErrors({ name: "x".repeat(121), code: "AB" })).toEqual({ name: NAME_ERROR });
    for (const code of ["A", "-AB", "AB-", "A B", "ABCDEFGHIJKLM"]) {
      expect(draftErrors({ name: "Acme", code }), code).toEqual({ code: CODE_ERROR });
    }
  });
});

describe("createErrors: a refused create under the field it names (AC-8)", () => {
  it("409 CLIENT_CODE_TAKEN goes under Code", () => {
    const e = new ApiFailure(409, "CLIENT_CODE_TAKEN", "This code is already used", {
      field: "code",
    });
    expect(createErrors(e)).toEqual({ code: CODE_TAKEN_ERROR });
  });

  it("422 goes under the fields its issues name", () => {
    const e = (paths: string[]) =>
      new ApiFailure(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
        issues: paths.map((path) => ({ path, code: "invalid_format" })),
      });
    expect(createErrors(e(["code"]))).toEqual({ code: CODE_ERROR });
    expect(createErrors(e(["name", "code"]))).toEqual({ name: NAME_ERROR, code: CODE_ERROR });
    // An unknown key (a forged field) names no form field: the message shows on top.
    expect(createErrors(e([""]))).toEqual({ form: "Some fields are missing or invalid" });
    expect(createErrors(new ApiFailure(422, "VALIDATION_FAILED", "Bad", "not an object"))).toEqual({
      form: "Bad",
    });
  });

  it("a create with no answer is unknown, never failed", () => {
    expect(createErrors(new ApiTimeout(true)).form).toContain("may or may not have gone through");
  });

  it("409 DEFAULT_WAREHOUSE_MISSING and other failures go on top of the form", () => {
    const e = new ApiFailure(
      409,
      "DEFAULT_WAREHOUSE_MISSING",
      "Set a default warehouse before creating a client",
    );
    expect(createErrors(e)).toEqual({ form: "Set a default warehouse before creating a client" });
    expect(createErrors(new ApiFailure(403, "FORBIDDEN", "Not allowed"))).toEqual({
      form: "Not allowed",
    });
    expect(createErrors(new ApiFailure(429, "RATE_LIMITED", "x")).form).toMatch(/Too many/);
    expect(createErrors(new TypeError("fetch failed"))).toEqual({
      form: "Something went wrong. Try again.",
    });
  });
});

describe("clientIdParam: the drawer's id from the URL", () => {
  it("keeps a UUID only", () => {
    expect(clientIdParam(ID)).toBe(ID);
    expect(clientIdParam(ID.toUpperCase())).toBe(ID);
    for (const junk of [null, undefined, "", "abc", "1", `${ID}x`, "../me", "' or 1=1"]) {
      expect(clientIdParam(junk), String(junk)).toBeNull();
    }
  });
});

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

describe("drawerStateOf (AC-9, AC-10)", () => {
  const pending = { isPending: true, isError: false, error: null };
  const failed = (error: unknown) => ({ isPending: false, isError: true, error });

  it("reads a junk id and a 404 the same", () => {
    expect(drawerStateOf("junk", pending)).toBe("unavailable");
    expect(drawerStateOf(ID, failed(new ApiFailure(404, "NOT_FOUND", "x")))).toBe("unavailable");
  });

  it("covers closed, loading, ready and any other failure", () => {
    expect(drawerStateOf(null, pending)).toBe("closed");
    expect(drawerStateOf(ID, pending)).toBe("loading");
    expect(drawerStateOf(ID, { isPending: false, isError: false, error: null })).toBe("ready");
    expect(drawerStateOf(ID, failed(new ApiFailure(500, "HTTP_500", "x")))).toBe("error");
    expect(drawerStateOf(ID, failed(new Error("offline")))).toBe("error");
  });

  it("keeps a loaded client when a refresh fails, but not after a 404", () => {
    const loaded = (error: unknown) => ({ ...failed(error), data: { id: ID } });
    expect(drawerStateOf(ID, loaded(new Error("offline")))).toBe("ready");
    expect(drawerStateOf(ID, loaded(new ApiFailure(403, "FORBIDDEN", "x")))).toBe("error");
    expect(drawerStateOf(ID, loaded(new ApiFailure(404, "NOT_FOUND", "x")))).toBe("unavailable");
  });
});

describe("client queries", () => {
  it("treats only a 404 as not available", () => {
    expect(isNotFound(new ApiFailure(404, "NOT_FOUND", "Client not found"))).toBe(true);
    expect(isNotFound(new ApiFailure(500, "HTTP_500", "x"))).toBe(false);
    expect(isNotFound(new Error("x"))).toBe(false);
  });

  it("drops a field the shared shape does not name, so an older web still works", () => {
    const detail = {
      id: ID,
      code: "AB",
      name: "Acme",
      status: "onboarding",
      warehouse: { id: OTHER, code: "W1", name: "Main" },
      createdAt: "2026-12-22T10:00:00.000Z",
      stores: [],
      storesTruncated: false,
    };
    expect(clientDetailSchema.parse(detail)).toEqual(detail);
    expect(clientDetailSchema.parse({ ...detail, orgId: OTHER })).toEqual(detail);
  });
});
