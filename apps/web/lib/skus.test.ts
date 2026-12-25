import { HANDLING_FLAGS } from "@pns/domain/browser";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout } from "./api";
import {
  dimensionsText,
  draftOf,
  EMPTY_SKU_DRAFT,
  FIELD_ERRORS,
  joinWeight,
  outcomeUnknown,
  readEdit,
  readNew,
  saveErrors,
  searchText,
  type Sku,
  type SkuDraft,
  skuSchema,
  skusUrl,
  splitWeight,
  withPendingBarcode,
} from "./skus";

const CLIENT = "0b9a8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const stored: Sku = {
  id: "6f1c2a4e-8b3d-4c5e-9f60-7a8b9c0d1e2f",
  client: { id: CLIENT, code: "ACME", name: "Acme Tees" },
  sku: "TEE-1",
  name: "Black tee",
  imageUrl: null,
  barcodes: ["111", "222"],
  weightOz: 20.5,
  lengthIn: 10,
  widthIn: 8.5,
  heightIn: 0.29,
  handlingFlags: ["fragile", "hazmat"],
  reorderLevel: null,
  safetyStock: 3,
  status: "active",
  createdAt: "2026-12-25T10:00:00.000Z",
  updatedAt: "2026-12-25T10:00:00.000Z",
};
const filled: SkuDraft = { ...EMPTY_SKU_DRAFT, clientId: CLIENT, sku: "A", name: "B" };

const errorsOf = (draft: Partial<SkuDraft>) => {
  const r = readNew({ ...filled, ...draft });
  return r.ok ? {} : r.errors;
};
const changes = (draft: Partial<SkuDraft>) => {
  const r = readEdit(stored, { ...draftOf(stored), ...draft });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.body;
};

describe("weight in pounds and ounces (spec 0014, Screens)", () => {
  it("splits and joins without changing a value, to the hundredth", () => {
    expect(splitWeight(20.5)).toEqual({ pounds: "1", ounces: "4.5" });
    expect(splitWeight(0.01)).toEqual({ pounds: "0", ounces: "0.01" });
    expect(splitWeight(16)).toEqual({ pounds: "1", ounces: "0" });
    expect(splitWeight(null)).toEqual({ pounds: "", ounces: "" });
    for (let hundredths = 1; hundredths <= 999_999; hundredths += 37) {
      const oz = hundredths / 100;
      const { pounds, ounces } = splitWeight(oz);
      expect(joinWeight(pounds, ounces)).toBe(oz);
    }
  });

  it("joins either field alone, ounces over a pound, and nothing at all", () => {
    expect(joinWeight("2", "")).toBe(32);
    expect(joinWeight("", "5.25")).toBe(5.25);
    expect(joinWeight("", "20")).toBe(20);
    expect(joinWeight(" ", "")).toBeNull();
  });

  it("refuses what is not a weight", () => {
    for (const [lb, oz] of [
      ["1.5", ""],
      ["x", ""],
      ["", "1.005"],
      ["", "-1"],
      ["1e3", ""],
    ] as const) {
      expect(joinWeight(lb, oz), `${lb} ${oz}`).toBeNaN();
      expect(errorsOf({ pounds: lb, ounces: oz })).toEqual({ weightOz: FIELD_ERRORS.weightOz });
    }
    expect(errorsOf({ pounds: "0", ounces: "0" })).toEqual({ weightOz: FIELD_ERRORS.weightOz });
    expect(errorsOf({ pounds: "625" })).toEqual({ weightOz: FIELD_ERRORS.weightOz });
  });
});

describe("readNew: the API's own rule, before the call (AC-15)", () => {
  it("passes a draft with only the needed fields", () => {
    expect(readNew(filled)).toEqual({
      ok: true,
      body: {
        clientId: CLIENT,
        sku: "A",
        name: "B",
        barcodes: [],
        weightOz: null,
        lengthIn: null,
        widthIn: null,
        heightIn: null,
        handlingFlags: [],
        reorderLevel: null,
        safetyStock: 0,
      },
    });
    expect(errorsOf({ safetyStock: "" })).toEqual({});
  });

  it("names each bad field", () => {
    expect(Object.keys(errorsOf({ clientId: null, sku: " ", name: "" })).sort()).toEqual([
      "clientId",
      "name",
      "sku",
    ]);
    expect(Object.keys(errorsOf({ lengthIn: "1" })).sort()).toEqual(["heightIn", "widthIn"]);
    expect(Object.keys(errorsOf({ reorderLevel: "1.5", safetyStock: "-1" })).sort()).toEqual([
      "reorderLevel",
      "safetyStock",
    ]);
    expect(errorsOf({ barcodes: ["ok", "x".repeat(256)] })).toEqual({
      barcodes: FIELD_ERRORS.barcodes,
      barcodeIndex: 1,
    });
  });
});

describe("withPendingBarcode", () => {
  it("adds the typed barcode trimmed, once, and empties the field", () => {
    const d = { ...filled, barcodes: ["1"] };
    expect(withPendingBarcode({ ...d, pendingBarcode: " 2 " })).toEqual({
      ...d,
      barcodes: ["1", "2"],
    });
    expect(withPendingBarcode({ ...d, pendingBarcode: "1" })).toEqual(d);
    expect(withPendingBarcode({ ...d, pendingBarcode: "  " })).toEqual(d);
  });
});

describe("readEdit: an edit sends only what differs (AC-16)", () => {
  it("sends nothing for an untouched form", () => {
    expect(changes({})).toEqual({});
    // Order is not a change, in barcodes or flags.
    expect(changes({ barcodes: ["222", "111"], handlingFlags: ["hazmat", "fragile"] })).toEqual({});
  });

  it("sends each changed field, a null for a cleared one, and the full barcode list", () => {
    expect(changes({ sku: "tee-1", name: "Tee" })).toEqual({ sku: "tee-1", name: "Tee" });
    expect(changes({ pounds: "", ounces: "" })).toEqual({ weightOz: null });
    expect(changes({ barcodes: ["111", "333"] })).toEqual({ barcodes: ["111", "333"] });
    expect(changes({ handlingFlags: [], reorderLevel: "5", safetyStock: "0" })).toEqual({
      handlingFlags: [],
      reorderLevel: 5,
      safetyStock: 0,
    });
  });

  it("treats a space typed at either end as no change", () => {
    expect(changes({ sku: " TEE-1 ", name: "Black tee " })).toEqual({});
  });

  it("checks what changed, and only that", () => {
    const bad = readEdit(stored, { ...draftOf(stored), name: " ", widthIn: "" });
    expect(bad).toEqual({
      ok: false,
      errors: { name: FIELD_ERRORS.name, widthIn: FIELD_ERRORS.widthIn },
    });
    // The database allows a weight of 0 and the API does not: it must not block a rename.
    const old: Sku = { ...stored, weightOz: 0, barcodes: ["a\tb"] };
    expect(readEdit(old, { ...draftOf(old), name: "Tee" })).toEqual({
      ok: true,
      body: { name: "Tee" },
    });
  });

  it("sends the fields of an unsure save again, also when they are back at the old value", () => {
    const back = readEdit(stored, draftOf(stored), new Set(["name", "weightOz"]));
    expect(back).toEqual({ ok: true, body: { name: "Black tee", weightOz: 20.5 } });
    const more = readEdit(stored, { ...draftOf(stored), safetyStock: "9" }, new Set(["sku"]));
    expect(more).toEqual({ ok: true, body: { sku: "TEE-1", safetyStock: 9 } });
  });

  it("sends the three dimensions together", () => {
    expect(changes({ widthIn: "9" })).toEqual({ lengthIn: 10, widthIn: 9, heightIn: 0.29 });
    expect(changes({ lengthIn: "", widthIn: "", heightIn: "" })).toEqual({
      lengthIn: null,
      widthIn: null,
      heightIn: null,
    });
  });
});

it("outcomeUnknown: anything but a plain no from the server", () => {
  for (const e of [new ApiTimeout(true), new TypeError("fetch failed")]) {
    expect(outcomeUnknown(e)).toBe(true);
  }
  expect(outcomeUnknown(new ApiFailure(502, "HTTP_502", "x"))).toBe(true);
  for (const status of [400, 401, 403, 404, 409, 422, 429]) {
    expect(outcomeUnknown(new ApiFailure(status, "X", "x")), String(status)).toBe(false);
  }
});

describe("saveErrors: a refused save under the field it names (AC-15, AC-16)", () => {
  const sent = { barcodes: ["1", "2"], isNew: true };
  const refused = (status: number, code: string, details?: unknown) =>
    new ApiFailure(status, code, `message of ${code}`, details);

  it("a taken code goes under SKU, a taken barcode under Barcodes, naming it", () => {
    expect(saveErrors(refused(409, "SKU_CODE_TAKEN", { field: "sku" }), sent)).toEqual({
      sku: "This client already has a product with this SKU.",
    });
    expect(
      saveErrors(refused(409, "BARCODE_TAKEN", { field: "barcodes", index: 1, skuId: "x" }), sent),
    ).toEqual({
      barcodes: "2 is already on another product of this client.",
      barcodeIndex: 1,
    });
    expect(saveErrors(refused(409, "BARCODE_TAKEN"), sent)).toEqual({
      barcodes: "One of these is already on another product of this client.",
    });
  });

  it("a 422 goes under the fields its issues name; one that names none, on the form", () => {
    const invalid = (paths: string[]) =>
      refused(422, "VALIDATION_FAILED", { issues: paths.map((path) => ({ path, code: "x" })) });
    expect(saveErrors(invalid(["name", "barcodes.1"]), sent)).toEqual({
      name: FIELD_ERRORS.name,
      barcodes: FIELD_ERRORS.barcodes,
      barcodeIndex: 1,
    });
    expect(saveErrors(invalid([""]), sent)).toEqual({ form: "message of VALIDATION_FAILED" });
  });

  it("the client's own refusals go under Client on a new product, on the form on an edit", () => {
    for (const e of [refused(409, "CLIENT_ARCHIVED"), refused(404, "NOT_FOUND")]) {
      expect(saveErrors(e, sent)).toEqual({ clientId: e.message });
      expect(saveErrors(e, { ...sent, isNew: false })).toEqual({ form: e.message });
    }
    expect(saveErrors(refused(409, "SKU_ARCHIVED"), { ...sent, isNew: false })).toEqual({
      form: "message of SKU_ARCHIVED",
    });
  });

  it("a save with no answer is unknown, never failed", () => {
    expect(saveErrors(new ApiTimeout(true), sent)).toEqual({
      form: expect.stringContaining("may or may not have gone through") as string,
    });
  });
});

it("search text and list URL: trimmed, capped, and left out when not set", () => {
  expect(searchText(null)).toBe("");
  expect(searchText("  mug ")).toBe("mug");
  expect(searchText("x".repeat(150))).toHaveLength(100);
  expect(skusUrl(null, { q: "", clientId: null })).toBe("/api/v1/skus?limit=50");
  expect(skusUrl("abc", { q: "50% & up", clientId: CLIENT })).toBe(
    `/api/v1/skus?limit=50&cursor=abc&q=50%25+%26+up&clientId=${CLIENT}`,
  );
});

it("dimensions read as L × W × H, and as nothing when there are none", () => {
  expect(dimensionsText(stored)).toBe("10 × 8.5 × 0.29 in");
  expect(dimensionsText({ lengthIn: null, widthIn: null, heightIn: null })).toBeNull();
});

it("a stored product survives the form unchanged, with every flag", () => {
  const p = { ...stored, handlingFlags: [...HANDLING_FLAGS] };
  expect(readEdit(p, draftOf(p))).toEqual({ ok: true, body: {} });
  expect(skuSchema.parse({ ...p, orgId: CLIENT })).toEqual(p);
});
