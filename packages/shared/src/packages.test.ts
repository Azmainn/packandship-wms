import { describe, expect, it } from "vitest";
import {
  orderPackageSchema,
  PACKAGE_SAVE_ERRORS,
  packageLookupInputSchema,
  packageLookupResultSchema,
  packageSaveInputSchema,
  packageSaveResultSchema,
  presetListSchema,
} from "./packages";

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const row = {
  orderId: id(1),
  expectedRevision: null,
  presetId: null,
  lengthIn: 10,
  widthIn: 8,
  heightIn: 4,
  weight: { source: "typed", oz: 20.5 },
  setBy: "hand",
};
const paths = (body: unknown) => {
  const parsed = packageSaveInputSchema.safeParse(body);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join("."));
};
const save = (over: object) => paths({ packages: [{ ...row, ...over }] });

describe("the save body (spec 0031, AC-9, AC-14, AC-18)", () => {
  it("takes 1 to 100 different orders", () => {
    const rows = (count: number) =>
      Array.from({ length: count }, (_, n) => ({ ...row, orderId: id(n) }));
    expect(paths({ packages: rows(100) })).toEqual([]);
    expect(paths({ packages: [] })).toEqual(["packages"]);
    expect(paths({ packages: rows(101) })).toEqual(["packages"]);
    const same = "aaaaaaaa-1111-4111-8111-111111111111";
    expect(
      paths({
        packages: [
          { ...row, orderId: same },
          { ...row, orderId: same.toUpperCase() },
        ],
      }),
    ).toEqual(["packages"]);
  });

  it("takes the three sizes or none, and none with a preset", () => {
    expect(save({ widthIn: null })).toEqual(["packages.0.widthIn"]);
    const { lengthIn: _l, widthIn: _w, heightIn: _h, ...bare } = row;
    expect(packageSaveInputSchema.parse({ packages: [{ ...bare, presetId: id(9) }] })).toEqual({
      packages: [{ ...row, presetId: id(9), lengthIn: null, widthIn: null, heightIn: null }],
    });
  });

  it("leaves out of range values to the row, so they never refuse the others", () => {
    expect(save({ lengthIn: 500 })).toEqual([]);
    expect(save({ lengthIn: 0 })).toEqual([]);
    expect(save({ weight: { source: "typed", oz: 9999 } })).toEqual([]);
    expect(save({ lengthIn: 1.001 })).toEqual(["packages.0.lengthIn"]);
  });

  it("takes no number for a weight the server works out, and no other key", () => {
    expect(save({ weight: { source: "products" } })).toEqual([]);
    expect(save({ weight: null })).toEqual([]);
    expect(save({ weight: { source: "products", oz: 5 } })).toEqual(["packages.0.weight"]);
    expect(save({ weight: { source: "typed" } })).toEqual(["packages.0.weight.oz"]);
    for (const key of ["orgId", "clientId", "revision", "presetName"]) {
      expect(save({ [key]: id(3) }), key).toEqual(["packages.0"]);
    }
  });

  it("needs the revision the person saw, which may be none", () => {
    const { expectedRevision: _, ...without } = row;
    expect(paths({ packages: [without] })).toEqual(["packages.0.expectedRevision"]);
    expect(save({ expectedRevision: 1 })).toEqual([]);
    expect(save({ expectedRevision: 0 })).toEqual(["packages.0.expectedRevision"]);
  });
});

describe("the lookup body", () => {
  it("takes 1 to 100 different orders", () => {
    expect(packageLookupInputSchema.safeParse({ orderIds: [id(1)] }).success).toBe(true);
    for (const orderIds of [[], [id(1), id(1)], Array.from({ length: 101 }, (_, n) => id(n))]) {
      expect(packageLookupInputSchema.safeParse({ orderIds }).success).toBe(false);
    }
  });
});

describe("the answers", () => {
  const values = {
    presetId: null,
    presetName: null,
    lengthIn: 10,
    widthIn: 8,
    heightIn: 4,
    weightOz: 20.5,
    weightSource: "typed",
  };
  const saved = {
    ...values,
    setBy: "hand",
    revision: 1,
    ready: true,
    problems: [],
    warnings: ["below_products_total"],
  };

  it("drop a field they do not name", () => {
    const extra = { carrierCostCents: 1, orgId: id(8) };
    expect(
      packageSaveResultSchema.parse({
        results: [{ orderId: id(1), ok: true, package: { ...saved, ...extra }, ...extra }],
      }),
    ).toEqual({ results: [{ orderId: id(1), ok: true, package: saved }] });
    expect(
      packageLookupResultSchema.parse({ results: [{ orderId: id(1), found: false, ...extra }] }),
    ).toEqual({ results: [{ orderId: id(1), found: false }] });
  });

  it("have a place for each refusal of a row, and for an order with nothing saved", () => {
    for (const code of PACKAGE_SAVE_ERRORS) {
      const result = { results: [{ orderId: id(1), ok: false, code }] };
      expect(packageSaveResultSchema.parse(result)).toEqual(result);
    }
    const result = {
      results: [
        {
          orderId: id(1),
          found: true,
          editable: true,
          saved: false,
          ...values,
          setBy: null,
          revision: null,
          productsWeightOz: null,
          itemsSignature: "f00d",
          ready: false,
          problems: ["weight_missing"],
          warnings: [],
          hintPresetIds: [id(4)],
        },
      ],
    };
    expect(packageLookupResultSchema.parse(result)).toEqual(result);
  });

  it("hold a preset list and the package of an order's detail", () => {
    const at = "2027-01-01T00:00:00.000Z";
    const list = {
      items: [
        {
          id: id(1),
          clientId: null,
          name: "Small carton",
          kind: "box",
          lengthIn: 10,
          widthIn: 8,
          heightIn: 4,
          tareWeightOz: 0,
          status: "active",
          createdAt: at,
          updatedAt: at,
        },
      ],
    };
    expect(presetListSchema.parse(list)).toEqual(list);
    const order = { ...values, revision: 3, ready: false, problems: ["items_changed"] };
    expect(orderPackageSchema.parse(order)).toEqual(order);
  });
});
