import { describe, expect, it } from "vitest";
import {
  ACTIONS,
  can,
  CLIENT_ROLES,
  maskShipTo,
  mfaRequired,
  PERMISSIONS,
  permissionsFor,
  project,
  ROLES,
  scopesFitRole,
  visibilityFor,
} from ".";

describe("permission table (spec 0005 AC-1)", () => {
  it("pins every role against every action", () => {
    const matrix = Object.fromEntries(
      ACTIONS.map((a) => [a, ROLES.map((r) => (can(r, a) ? r : "-")).join(" ")]),
    );
    expect(matrix).toMatchInlineSnapshot(`
      {
        "audit.read": "admin - - - - -",
        "batches.manage": "admin - supervisor - - -",
        "billing.manage": "admin finance - - - -",
        "billing.read": "admin finance - - client_admin client_viewer",
        "catalog.manage": "admin - supervisor - - -",
        "clients.manage": "admin - - - - -",
        "clients.read": "admin finance supervisor operator client_admin client_viewer",
        "dispatch.work": "admin - supervisor operator - -",
        "invites.manage": "admin - - - client_admin -",
        "invites.read": "admin - - - client_admin -",
        "labels.buy": "admin - supervisor operator - -",
        "labels.void": "admin - supervisor - - -",
        "markup.manage": "admin finance - - - -",
        "me.read": "admin finance supervisor operator client_admin client_viewer",
        "orders.cancel": "admin - supervisor - - -",
        "orders.create": "admin - supervisor - client_admin -",
        "orders.edit": "admin - supervisor - client_admin -",
        "orders.hold": "admin - supervisor operator - -",
        "orders.notes": "admin finance supervisor operator client_admin -",
        "orders.read": "admin finance supervisor operator client_admin client_viewer",
        "orders.release": "admin - supervisor - - -",
        "orders.request_cancel": "- - - - client_admin -",
        "reports.read": "admin finance supervisor - client_admin client_viewer",
        "returns.request": "admin - supervisor - client_admin -",
        "returns.work": "admin - supervisor operator - -",
        "stock.approve": "admin - supervisor - - -",
        "stock.read": "admin finance supervisor operator client_admin client_viewer",
        "stock.work": "admin - supervisor operator - -",
        "users.manage": "admin - - - client_admin -",
        "users.read": "admin - - - client_admin -",
        "users.reset_two_factor": "admin - - - - -",
        "wallet.top_up": "admin finance - - client_admin -",
      }
    `);
  });

  it("denies by default", () => {
    expect(can("admin", "orders.delete")).toBe(false);
    expect(can("root", "me.read")).toBe(false);
    expect(can(undefined, "me.read")).toBe(false);
    expect(can("admin", "toString")).toBe(false);
    expect(can("admin", "__proto__")).toBe(false);
  });

  it("client viewers can't change anything; admins can do all but what only a client asks", () => {
    expect(permissionsFor("client_viewer").every((a) => a.endsWith(".read"))).toBe(true);
    // Staff answer a cancellation request, they never make one (spec 0023 AC-1).
    expect(ACTIONS.filter((a) => !can("admin", a))).toEqual(["orders.request_cancel"]);
    expect(Object.values(PERMISSIONS).every((roles) => roles.length > 0)).toBe(true);
  });

  it("two factor and client roles match spec 0004", () => {
    expect(ROLES.filter(mfaRequired)).toEqual(["admin", "finance", "client_admin"]);
    expect(CLIENT_ROLES).toEqual(["client_admin", "client_viewer"]);
  });
});

describe("visibility (AC-5)", () => {
  const value = { id: "1", clientPriceCents: 900, platformPriceCents: 800, costCents: 700 };
  const strip = <K extends keyof typeof value>(...keys: K[]) => ({
    parse: (v: unknown) =>
      Object.fromEntries(keys.map((k) => [k, (v as typeof value)[k]])) as Pick<typeof value, K>,
  });
  const schemas = {
    platform: strip("id", "clientPriceCents", "platformPriceCents", "costCents"),
    three_pl: strip("id", "clientPriceCents", "platformPriceCents"),
    client_price: strip("id", "clientPriceCents"),
  };

  it("gives admin and finance the 3PL's level, everyone else the client price (spec 0029 AC-11)", () => {
    expect(Object.fromEntries(ROLES.map((r) => [r, visibilityFor(r).money]))).toEqual({
      admin: "three_pl",
      finance: "three_pl",
      supervisor: "client_price",
      operator: "client_price",
      client_admin: "client_price",
      client_viewer: "client_price",
    });
  });

  it("sends the carrier cost to no role, and the 3PL's price to admin and finance only", () => {
    const keys = (r: (typeof ROLES)[number]) => Object.keys(project(r, value, schemas)).sort();
    for (const role of ROLES) {
      const staffMoney = role === "admin" || role === "finance";
      expect(keys(role), role).toEqual(
        staffMoney ? ["clientPriceCents", "id", "platformPriceCents"] : ["clientPriceCents", "id"],
      );
    }
  });

  it("masks customer details for finance only", () => {
    expect(ROLES.filter((r) => visibilityFor(r).customer === "masked")).toEqual(["finance"]);
  });
});

describe("maskShipTo (AC-6)", () => {
  it("keeps city, region, country and 3 postal characters", () => {
    expect(
      maskShipTo({
        name: "Jane Mary Doe",
        company: "Acme",
        address1: "1 Main St",
        address2: "Unit 4",
        city: "Austin",
        region: "TX",
        postalCode: "78701",
        country: "US",
        email: "jane@example.com",
        phone: "5125550100",
      }),
    ).toEqual({
      name: "J. D***",
      company: null,
      address1: null,
      address2: null,
      city: "Austin",
      region: "TX",
      postalCode: "787**",
      country: "US",
      email: null,
      phone: null,
    });
  });

  it("masks a ZIP+4 the same as a 5 digit ZIP", () => {
    expect(maskShipTo({ name: "A B", postalCode: "78701-1234", country: "US" }).postalCode).toBe(
      "787**",
    );
  });

  it("handles one word names, blanks and short postal codes", () => {
    const m = maskShipTo({ name: " cher ", postalCode: "12", city: " ", country: "US" });
    expect(m).toMatchObject({ name: "C***", postalCode: "12", city: null, region: null });
    expect(maskShipTo({ name: null, country: "US" }).name).toBeNull();
    expect(maskShipTo({ name: "", postalCode: "", country: "US" })).toMatchObject({
      name: null,
      postalCode: null,
    });
  });
});

describe("scopesFitRole (AC-12)", () => {
  const w = ["w"];
  const c = ["c"];
  it.each([
    ["admin", [], [], true],
    ["finance", c, [], false],
    ["admin", [], w, false],
    ["supervisor", [], w, true],
    ["operator", [], [], false],
    ["operator", c, w, false],
    ["client_admin", c, [], true],
    ["client_viewer", [], [], false],
    ["client_viewer", c, w, false],
  ] as const)("%s clients=%j warehouses=%j -> %s", (role, clientIds, warehouseIds, ok) => {
    expect(scopesFitRole(role, { clientIds, warehouseIds })).toBe(ok);
  });
});
