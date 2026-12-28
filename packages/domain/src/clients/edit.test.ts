import { describe, expect, it } from "vitest";
import { checkAddress, normalizeShipTo } from "../orders/address";
import { clientEditInputSchema, sameReturnAddress, US_REGIONS } from "./edit";

const ADDRESS = {
  name: "Acme Returns",
  address1: "1 Main St",
  city: "Austin",
  region: "TX",
  postalCode: "78701",
};
/** An address always travels with the one it replaces. */
const parse = (returnAddress: unknown) =>
  clientEditInputSchema.safeParse({ returnAddress, previousReturnAddress: null });
/** The field paths a body is refused for. */
const refused = (body: unknown) => {
  const r = clientEditInputSchema.safeParse(body);
  return r.success ? [] : r.error.issues.map((i) => i.path.join("."));
};
const refusedAddress = (change: object) =>
  refused({ returnAddress: { ...ADDRESS, ...change }, previousReturnAddress: null });

describe("client edit (spec 0015 AC-1)", () => {
  it("takes any one field, and trims the name", () => {
    expect(clientEditInputSchema.parse({ name: "  Acme " })).toEqual({ name: "Acme" });
    expect(clientEditInputSchema.parse({ shippingOnly: true })).toEqual({ shippingOnly: true });
    const cleared = { returnAddress: null, previousReturnAddress: null };
    expect(clientEditInputSchema.parse(cleared)).toEqual(cleared);
  });

  it("takes a new address only with the one it replaces, and neither alone", () => {
    for (const body of [{ returnAddress: null }, { previousReturnAddress: null }]) {
      expect(refused(body), JSON.stringify(body)).toEqual(["previousReturnAddress"]);
    }
  });

  it("refuses an empty body and any other key", () => {
    expect(refused({})).toEqual([""]);
    for (const key of ["code", "status", "warehouseId", "orgId", "clientId", "archivedAt"]) {
      expect(refused({ name: "Acme", [key]: "x" }), key).toEqual([""]);
    }
  });

  it("holds the name to 1 to 120 visible characters", () => {
    expect(refused({ name: "x".repeat(120) })).toEqual([]);
    for (const name of ["", "  ", "x".repeat(121), "a\nb", "a\u0000b", 1, null]) {
      expect(refused({ name }), JSON.stringify(name)).toEqual(["name"]);
    }
    expect(refused({ shippingOnly: "true" })).toEqual(["shippingOnly"]);
  });
});

describe("return address (spec 0015 AC-2)", () => {
  it("trims every text, drops empty optional fields and always stores US", () => {
    const parsed = parse({
      name: " Acme Returns ",
      company: "  ",
      address1: " 1 Main St",
      address2: "",
      city: "Austin ",
      region: " TX ",
      postalCode: " 78701-1234 ",
      phone: "",
    });
    expect(parsed.data).toStrictEqual({
      returnAddress: { ...ADDRESS, postalCode: "78701-1234", country: "US" },
      previousReturnAddress: null,
    });
  });

  it("keeps the optional fields that hold something", () => {
    const extra = { company: "Acme Inc", address2: "Dock 4", phone: "+1 (512) 555-0100" };
    expect(parse({ ...ADDRESS, ...extra, country: "US" }).data).toStrictEqual({
      returnAddress: { ...ADDRESS, ...extra, country: "US" },
      previousReturnAddress: null,
    });
  });

  it("names the bad field", () => {
    const cases: [string, unknown[]][] = [
      ["name", ["", "x".repeat(101), undefined, null, "a\nb"]],
      ["company", ["x".repeat(101), null]],
      ["address1", ["", "x".repeat(101), undefined]],
      ["address2", ["x".repeat(101)]],
      ["city", ["", "x".repeat(61), undefined]],
      ["region", ["ZZ", "tx", "Texas", "", undefined]],
      ["postalCode", ["1234", "12345-67", "123456", "12345 6789", "", undefined]],
      ["country", ["CA", "USA", ""]],
      ["phone", ["123456", "1".repeat(21), "555-0100 x1"]],
    ];
    for (const [field, values] of cases) {
      for (const value of values) {
        expect(refusedAddress({ [field]: value }), `${field} ${JSON.stringify(value)}`).toEqual([
          `returnAddress.${field}`,
        ]);
      }
    }
    expect(refusedAddress({ email: "a@b.test" })).toEqual(["returnAddress"]);
    expect(refused({ returnAddress: "1 Main St", previousReturnAddress: null })).toEqual([
      "returnAddress",
    ]);
  });

  it("uses the same region codes as the ship to check", () => {
    expect(US_REGIONS).toHaveLength(62);
    const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
    const valid = letters
      .flatMap((x) => letters.map((y) => x + y))
      .filter(
        (region) =>
          checkAddress(normalizeShipTo({ ...ADDRESS, region, country: "US" }), "US").length === 0,
      );
    expect(US_REGIONS).toEqual(valid);
  });

  it("compares two addresses field by field, whatever the key order", () => {
    const a = { ...ADDRESS, country: "US" as const };
    const shuffled = { country: "US" as const, ...Object.fromEntries(Object.entries(a).reverse()) };
    expect(sameReturnAddress(a, shuffled as typeof a)).toBe(true);
    expect(sameReturnAddress(a, { ...a, phone: "5125550100" })).toBe(false);
    expect(sameReturnAddress(a, null)).toBe(false);
    expect(sameReturnAddress(null, null)).toBe(true);
  });
});
