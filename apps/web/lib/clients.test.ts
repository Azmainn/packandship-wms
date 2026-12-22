import { describe, expect, it } from "vitest";
import { ApiFailure } from "./api";
import {
  CODE_ERROR,
  CODE_TAKEN_ERROR,
  clientDetailSchema,
  clientIdParam,
  createErrors,
  draftAfter,
  draftErrors,
  EMPTY_DRAFT,
  invitePrefill,
  inviteLink,
  NAME_ERROR,
  type NewClientDraft,
} from "./clients";
import { clientListUrl, isNotFound } from "./clients-query";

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
    roles: ["admin", "finance", "supervisor", "operator", "client_admin", "client_viewer"],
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

describe("client queries", () => {
  it("asks for 50 a page, with the cursor when there is one", () => {
    expect(clientListUrl(null)).toBe("/api/v1/clients?limit=50");
    expect(clientListUrl("a b/c")).toBe("/api/v1/clients?limit=50&cursor=a+b%2Fc");
  });

  it("treats only a 404 as not available", () => {
    expect(isNotFound(new ApiFailure(404, "NOT_FOUND", "Client not found"))).toBe(true);
    expect(isNotFound(new ApiFailure(500, "HTTP_500", "x"))).toBe(false);
    expect(isNotFound(new Error("x"))).toBe(false);
  });

  it("refuses a detail with an extra field (strict shared schema)", () => {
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
    expect(clientDetailSchema.safeParse(detail).success).toBe(true);
    expect(clientDetailSchema.safeParse({ ...detail, orgId: OTHER }).success).toBe(false);
  });
});
