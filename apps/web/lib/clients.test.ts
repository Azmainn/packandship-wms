import { describe, expect, it } from "vitest";
import { CLIENT_STATUSES, clientCommandsFrom } from "@pns/domain/browser";
import { ApiFailure, ApiTimeout } from "./api";
import {
  addressIsEmpty,
  addressLines,
  clientActions,
  type ClientDetail,
  isUnsure,
  changedAddress,
  clientEditErrors,
  clientsUrl,
  commandLanded,
  EDIT_ERRORS,
  editDraftOf,
  EMPTY_ADDRESS,
  NO_FILTER,
  pausedNotice,
  readClientEdit,
  saveFailure,
  searchText,
  setupList,
  statusFilter,
  CODE_ERROR,
  CODE_TAKEN_ERROR,
  clientDetailSchema,
  createErrors,
  draftAfter,
  draftErrors,
  EMPTY_DRAFT,
  NAME_ERROR,
  type NewClientDraft,
} from "./clients";
import { drawerStateOf, isNotFound, recordIdParam } from "./drawer-param";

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
      form: "The client may not be saved. Something went wrong. Try again.",
    });
  });
});

describe("recordIdParam: the drawer's id from the URL", () => {
  it("keeps a UUID only", () => {
    expect(recordIdParam(ID)).toBe(ID);
    expect(recordIdParam(ID.toUpperCase())).toBe(ID);
    for (const junk of [null, undefined, "", "abc", "1", `${ID}x`, "../me", "' or 1=1"]) {
      expect(recordIdParam(junk), String(junk)).toBeNull();
    }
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
      updatedAt: "2026-12-22T10:00:00.000Z",
      shippingOnly: false,
      returnAddress: null,
      userCount: null,
      invitedCount: null,
      stores: [],
      storesTruncated: false,
    };
    expect(clientDetailSchema.parse(detail)).toEqual(detail);
    expect(clientDetailSchema.parse({ ...detail, orgId: OTHER })).toEqual(detail);
  });
});

const ADDRESS = {
  name: "Acme Returns",
  address1: "1 Main St",
  city: "Austin",
  region: "TX",
  postalCode: "78701",
  country: "US" as const,
};
const STORED: ClientDetail = {
  id: ID,
  code: "ACME",
  name: "Acme Tees",
  status: "active",
  warehouse: { id: OTHER, code: "W1", name: "Main" },
  createdAt: "2026-12-22T10:00:00.000Z",
  updatedAt: "2026-12-22T10:00:00.000Z",
  shippingOnly: false,
  returnAddress: ADDRESS,
  userCount: 2,
  invitedCount: 0,
  stores: [],
  storesTruncated: false,
};
const store = (
  channel: "manual" | "shopify",
  status: ClientDetail["stores"][number]["status"],
): ClientDetail["stores"][number] => ({
  id: OTHER,
  channel,
  name: "S",
  status,
  shopDomain: null,
  lastSyncedAt: null,
});

describe("the list's filter in the URL (spec 0015 AC-15)", () => {
  it("reads only what the API takes", () => {
    expect(searchText(null)).toBe("");
    expect(searchText("  acme ")).toBe("acme");
    expect(searchText("x".repeat(200))).toHaveLength(120);
    expect(statusFilter("paused")).toBe("paused");
    for (const junk of [null, "", "all", "Paused", "gone"]) expect(statusFilter(junk)).toBeNull();
  });

  it("leaves out a filter that is not set", () => {
    expect(clientsUrl(null, NO_FILTER)).toBe("/api/v1/clients?limit=50");
    expect(clientsUrl("abc", { q: "a&b", status: "archived" })).toBe(
      "/api/v1/clients?limit=50&cursor=abc&q=a%26b&status=archived",
    );
  });
});

describe("clientActions: one main button and a menu by status (spec 0015 AC-15)", () => {
  it("matches the spec", () => {
    expect(clientActions("onboarding")).toEqual({ main: "activate", menu: ["edit", "archive"] });
    expect(clientActions("active")).toEqual({ main: "edit", menu: ["pause", "archive"] });
    expect(clientActions("paused")).toEqual({ main: "resume", menu: ["edit", "archive"] });
    expect(clientActions("archived")).toEqual({ main: "restore", menu: [] });
  });

  it("offers every command the domain allows, and no other", () => {
    for (const status of CLIENT_STATUSES) {
      const { main, menu } = clientActions(status);
      const commands = [main, ...menu].filter((action) => action !== "edit");
      expect(commands.sort(), status).toEqual(clientCommandsFrom(status).sort());
    }
  });
});

describe("setupList (spec 0015 AC-9)", () => {
  it("says what is missing", () => {
    expect(
      setupList({
        returnAddress: null,
        userCount: 0,
        invitedCount: 0,
        stores: [store("manual", "active")],
      }),
    ).toEqual({
      returnAddress: "Not added. Returns come back to the warehouse.",
      users: "No user invited yet",
      nobody: true,
      salesChannel: "None. Manual and CSV orders only.",
    });
  });

  it("says what is there", () => {
    const setup = (userCount: number, ...stores: ClientDetail["stores"]) =>
      setupList({ returnAddress: ADDRESS, userCount, invitedCount: 0, stores });
    expect(setup(1).returnAddress).toBe("Added");
    expect(setup(1).users).toBe("1 user");
    expect(setup(2).users).toBe("2 users");
    expect(setup(2, store("shopify", "disconnected")).salesChannel).toBe("Added, not connected");
    expect(setup(2, store("shopify", "paused")).salesChannel).toBe("Added, not connected");
    expect(
      setup(2, store("shopify", "disconnected"), store("shopify", "active")).salesChannel,
    ).toBe("Connected");
    expect(setup(2, store("shopify", "archived")).salesChannel).toBe(
      "None. Manual and CSV orders only.",
    );
  });
});

describe("the setup list counts people with access and people invited (owner, 26 Dec 2026)", () => {
  it.each([
    [1, 1, "1 user, 1 invited"],
    [0, 2, "2 invited"],
    [3, 0, "3 users"],
    [0, 0, "No user invited yet"],
  ])("%i and %i: %s", (userCount, invitedCount, users) => {
    const setup = setupList({ returnAddress: null, userCount, invitedCount, stores: [] });
    expect([setup.users, setup.nobody]).toEqual([users, userCount + invitedCount === 0]);
  });
});

describe("a failed save, in words", () => {
  it("says refused or maybe saved, then why", () => {
    expect(saveFailure(new ApiFailure(409, "X", "It is archived"))).toBe(
      "Client not saved. It is archived",
    );
    expect(saveFailure(new TypeError("fetch failed"))).toMatch(/^The client may not be saved\. /);
  });

  it("knows a command that had landed after all", () => {
    const now = (status: string) => new ApiFailure(409, "CLIENT_STATUS_CONFLICT", "x", { status });
    expect(commandLanded("pause", now("paused"))).toBe(true);
    expect(commandLanded("pause", now("archived"))).toBe(false);
    expect(commandLanded("pause", new ApiFailure(409, "OTHER", "x", { status: "paused" }))).toBe(
      false,
    );
  });

  it("does not blame another client for a code after an unclear first try", () => {
    const taken = new ApiFailure(409, "CLIENT_CODE_TAKEN", "x");
    expect(createErrors(taken)).toEqual({ code: CODE_TAKEN_ERROR });
    expect(createErrors(taken, true).code).toContain("maybe by the client you just tried");
  });

  it("reads the address someone else saved from the refusal", () => {
    const changed = (details: unknown) =>
      changedAddress(new ApiFailure(409, "CLIENT_ADDRESS_CHANGED", "x", details));
    expect(changed({ returnAddress: ADDRESS })).toEqual(ADDRESS);
    expect(changed({ returnAddress: null })).toBeNull();
    expect(changed("junk")).toBeUndefined();
    expect(changedAddress(new TypeError("x"))).toBeUndefined();
  });
});

describe("pausedNotice (spec 0015 AC-8)", () => {
  it("names up to three, then says more", () => {
    expect(pausedNotice([])).toBeNull();
    expect(pausedNotice(["Acme Tees"])).toBe(
      "Acme Tees is paused. Orders keep arriving, but nothing ships until the warehouse team resumes the account.",
    );
    expect(pausedNotice(["A", "B"])).toMatch(/^A and B are paused\. .* resumes the accounts\.$/);
    expect(pausedNotice(["A", "B", "C"])).toMatch(/^A, B and C are paused\./);
    expect(pausedNotice(["A", "B", "C", "D"])).toMatch(/^A, B, C and more are paused\./);
  });
});

describe("the edit form (spec 0015 AC-15)", () => {
  const draft = editDraftOf(STORED);

  it("opens with the stored values", () => {
    expect(draft).toEqual({
      name: "Acme Tees",
      shippingOnly: false,
      address: { ...EMPTY_ADDRESS, ...ADDRESS, country: undefined },
    });
    expect(editDraftOf({ ...STORED, returnAddress: null }).address).toEqual(EMPTY_ADDRESS);
    expect(addressLines({ ...ADDRESS, address2: "Dock 4" })).toEqual([
      "Acme Returns",
      "1 Main St",
      "Dock 4",
      "Austin, TX 78701",
    ]);
  });

  it("sends only what differs, trimmed", () => {
    expect(readClientEdit(STORED, draft)).toEqual({ ok: true, body: {} });
    expect(readClientEdit(STORED, { ...draft, name: " Acme Tees " })).toEqual({
      ok: true,
      body: {},
    });
    expect(readClientEdit(STORED, { ...draft, name: " Acme " })).toEqual({
      ok: true,
      body: { name: "Acme" },
    });
    expect(readClientEdit(STORED, { ...draft, shippingOnly: true })).toEqual({
      ok: true,
      body: { shippingOnly: true },
    });
    const address = { ...draft.address, phone: "512 555 0100" };
    expect(readClientEdit(STORED, { ...draft, address })).toEqual({
      ok: true,
      body: {
        returnAddress: { ...ADDRESS, phone: "512 555 0100" },
        previousReturnAddress: ADDRESS,
      },
    });
  });

  it("sends a field again after a save with no clear answer, even with the old value back", () => {
    expect(readClientEdit(STORED, draft, new Set(["name", "shippingOnly"]))).toEqual({
      ok: true,
      body: { name: "Acme Tees", shippingOnly: false },
    });
    const none = { ...STORED, returnAddress: null };
    expect(readClientEdit(none, editDraftOf(none), new Set(["returnAddress"]))).toEqual({
      ok: true,
      body: { returnAddress: null, previousReturnAddress: null },
    });
  });

  it("knows a refusal from a save that may have landed", () => {
    for (const status of [401, 403, 404, 409, 422, 429])
      expect(isUnsure(new ApiFailure(status, "X", "x")), String(status)).toBe(false);
    for (const error of [
      new ApiFailure(500, "X", "x"),
      new ApiFailure(503, "X", "x"),
      new ApiTimeout(true),
      new TypeError("fetch failed"),
    ])
      expect(isUnsure(error)).toBe(true);
  });

  it("clears the address when every field is empty, and only then", () => {
    const cleared = { ...draft, address: { ...EMPTY_ADDRESS, city: "  " } };
    expect(addressIsEmpty(cleared.address)).toBe(true);
    expect(readClientEdit(STORED, cleared)).toEqual({
      ok: true,
      body: { returnAddress: null, previousReturnAddress: ADDRESS },
    });
    // Nothing to clear is no change.
    expect(readClientEdit({ ...STORED, returnAddress: null }, cleared)).toEqual({
      ok: true,
      body: {},
    });
  });

  it("names every bad field before the call", () => {
    const read = readClientEdit(STORED, {
      name: "",
      shippingOnly: false,
      address: { ...EMPTY_ADDRESS, city: "Austin", postalCode: "787", phone: "12" },
    });
    expect(read).toEqual({
      ok: false,
      errors: Object.fromEntries(
        [
          "name",
          "returnAddress.name",
          "returnAddress.address1",
          "returnAddress.region",
          "returnAddress.postalCode",
          "returnAddress.phone",
        ].map((field) => [field, EDIT_ERRORS[field as keyof typeof EDIT_ERRORS]]),
      ),
    });
  });

  it("puts a refusal under the field it names", () => {
    const open = new ApiFailure(409, "CLIENT_HAS_OPEN_ORDERS", "This client has 2 open orders.");
    expect(clientEditErrors(open)).toEqual({ shippingOnly: "This client has 2 open orders." });
    const stock = new ApiFailure(409, "CLIENT_HAS_STOCK", "This client still has stock.", {
      count: 2,
    });
    expect(clientEditErrors(stock)).toEqual({ shippingOnly: "This client still has stock." });
    const invalid = (path: string) =>
      new ApiFailure(422, "VALIDATION_FAILED", "Bad", { issues: [{ path, code: "x" }] });
    expect(clientEditErrors(invalid("returnAddress.city"))).toEqual({
      "returnAddress.city": EDIT_ERRORS["returnAddress.city"],
    });
    expect(clientEditErrors(invalid("orgId"))).toEqual({ form: "Bad" });
    const archived = new ApiFailure(409, "CLIENT_ARCHIVED", "This client is archived");
    expect(clientEditErrors(archived)).toEqual({ form: "This client is archived" });
    expect(clientEditErrors(new ApiTimeout(true)).form).toContain("may or may not have gone");
  });
});
