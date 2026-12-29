import { describe, expect, it } from "vitest";
import {
  countryCode,
  csvLine,
  groupImportRows,
  guessImportMapping,
  IMPORT_FIELD_LABELS,
  IMPORT_FIELDS,
  type ImportCells,
  isImportHeader,
  missingImportFields,
  orderErrors,
  readPlacedDate,
  unguardCell,
} from "./index";

// Spec 0025: the pure part of the CSV import. Made up people only.
const HEADER = ["Order", "Name", "Address", "City", "State", "ZIP", "Country", "SKU", "Qty"];
const MAPPING = guessImportMapping(HEADER);
const GOOD = ["1001", "Jane Smith", "1 Main St", "Austin", "TX", "78701", "", "TEE", "2"];
const file = { columns: HEADER.length, warehouseCountry: "US" };
/** The good row with some cells changed, by their place. */
const row = (rowNo: number, change: Record<number, string> = {}): ImportCells => ({
  rowNo,
  cells: GOOD.map((cell, i) => change[i] ?? cell),
});
const group = (rows: ImportCells[], mapping = MAPPING) => groupImportRows(rows, mapping, file);
const errorsOf = (change: Record<number, string>) => group([row(2, change)])[0]!.rows[0]!.errors;

describe("columns (AC-2)", () => {
  it("reads its own labels back, one column for each field", () => {
    const labels = IMPORT_FIELDS.map((field) => IMPORT_FIELD_LABELS[field]);
    expect(guessImportMapping(labels)).toEqual(
      Object.fromEntries(IMPORT_FIELDS.map((field, i) => [field, i])),
    );
    expect(isImportHeader(labels)).toBe(true);
  });

  it("knows other spellings and takes the ship to name before the buyer's", () => {
    expect(
      guessImportMapping(["Name", "Order-ID", "Shipping Name", "ship_to_address1", "Item SKU"]),
    ).toEqual({ name: 2, reference: 1, address1: 3, sku: 4 });
    // Never the billing side, and nothing for a name it does not know.
    expect(guessImportMapping(["Billing Name", "Foo", ""])).toEqual({});
  });

  it("names the required fields without a column", () => {
    expect(missingImportFields({ sku: 0 })).toEqual(["reference", "quantity"]);
    expect(missingImportFields(MAPPING)).toEqual([]);
  });

  it("a row of data is no header", () => {
    expect(isImportHeader(HEADER)).toBe(true);
    for (const cells of [
      GOOD,
      ["", " "],
      [],
      ["a", "jane@example.com"],
      ["a", " 2 "],
      ["9.5"],
      ["a", "78701-1234"],
      ["+1 (512) 555-0100"],
    ]) {
      expect(isImportHeader(cells), cells.join()).toBe(false);
    }
  });
});

describe("countries (AC-5)", () => {
  it.each([
    ["us", "US"],
    ["CA", "CA"],
    [" United States ", "US"],
    ["U.S.A.", "US"],
    ["The Netherlands", "NL"],
    ["Côte d’Ivoire", "CI"],
    ["St. Lucia", "LC"],
    ["Trinidad & Tobago", "TT"],
    ["Korea, Republic of", "KR"],
    ["England", "GB"],
    ["Puerto Rico", "PR"],
  ])("%s is %s", (text, code) => expect(countryCode(text)).toBe(code));

  it.each(["XX", "Untied States", "Texas", "", "constructor", "CAN"])("%s is unknown", (text) =>
    expect(countryCode(text)).toBeUndefined(),
  );
});

describe("dates", () => {
  it.each([
    ["2026-12-05", "2026-12-05T12:00:00.000Z"],
    ["12/5/2026", "2026-12-05T12:00:00.000Z"],
    ["12/05/26", "2026-12-05T12:00:00.000Z"],
    ["2026-12-05T08:30:00Z", "2026-12-05T08:30:00.000Z"],
    ["2026-12-05 08:30:10 -0500", "2026-12-05T13:30:10.000Z"],
    ["12/5/2026 1:05 PM", "2026-12-05T13:05:00.000Z"],
    ["12/5/2026 12:05 am", "2026-12-05T00:05:00.000Z"],
  ])("%s", (text, iso) => expect(readPlacedDate(text)?.toISOString()).toBe(iso));

  it.each([
    "2026-02-30",
    "13/01/2026",
    "tomorrow",
    "2026",
    "1/1/2026 13:00 PM",
    "2026-01-01 25:00",
  ])("%s is no date", (text) => expect(readPlacedDate(text)).toBeUndefined());
});

describe("rows and orders (AC-3, AC-5)", () => {
  it("a good row has no error; the address is written as orders store it", () => {
    const [one] = group([row(2, { 4: "Texas" })]);
    expect(one).toMatchObject({
      reference: "1001",
      rows: [{ rowNo: 2, sku: "TEE", quantity: 2, errors: [], placedAt: null, tags: [] }],
    });
    expect(one!.rows[0]!.shipTo).toMatchObject({ region: "TX", country: "US", email: null });
  });

  it.each([
    [{ 0: " " }, ["REFERENCE_MISSING"]],
    [{ 7: "" }, ["SKU_MISSING"]],
    [{ 8: "" }, ["QUANTITY_MISSING"]],
    [{ 8: "two" }, ["QUANTITY_INVALID"]],
    [{ 8: "1.5" }, ["QUANTITY_INVALID"]],
    [{ 8: "-1" }, ["QUANTITY_INVALID"]],
    [{ 8: "1,000" }, ["QUANTITY_INVALID"]],
    [{ 6: "Untied States" }, ["COUNTRY_UNKNOWN"]],
    [{ 6: "Canada" }, []],
    [{ 8: "2.0" }, []],
    [{ 0: "", 7: "", 8: "" }, ["REFERENCE_MISSING", "SKU_MISSING", "QUANTITY_MISSING"]],
  ])("%j is %j", (change, errors) => expect(errorsOf(change)).toEqual(errors));

  it("a cell past the header says so, unless it is empty", () => {
    const [one, two] = group([
      { rowNo: 2, cells: [...GOOD, "2"] },
      { rowNo: 3, cells: ["1002", ...GOOD.slice(1), "", " "] },
    ]);
    expect(one!.rows[0]!.errors).toEqual(["TOO_MANY_CELLS"]);
    expect(two!.rows[0]!.errors).toEqual([]);
  });

  it("a row with fewer cells reads the rest as empty", () => {
    expect(group([{ rowNo: 2, cells: ["1001"] }])[0]!.rows[0]!.errors).toEqual([
      "SKU_MISSING",
      "QUANTITY_MISSING",
    ]);
  });

  it("rows with one reference are one order, also when other rows stand between", () => {
    const groups = group([
      row(2),
      row(3, { 0: "1002" }),
      row(4, { 0: " \u200e1001\u202c\u200b", 7: "MUG", 4: "Texas" }),
      row(5, { 0: "" }),
      row(6, { 0: "" }),
    ]);
    expect(groups.map((g) => [g.reference, g.rows.map((r) => r.rowNo)])).toEqual([
      ["1001", [2, 4]],
      ["1002", [3]],
      [null, [5]],
      [null, [6]],
    ]);
    expect(groups[0]!.rows.flatMap((r) => r.errors)).toEqual([]);
  });

  it("rows that disagree on an address field are all errors", () => {
    for (const change of [{ 1: "John Smith" }, { 5: "" }, { 6: "CA" }]) {
      const [one] = group([row(2), row(3), row(4, change)]);
      expect(one!.rows.map((r) => r.errors)).toEqual([
        ["ROWS_DISAGREE"],
        ["ROWS_DISAGREE"],
        ["ROWS_DISAGREE"],
      ]);
    }
  });

  it("a good row waits with the bad row of its order", () => {
    expect(orderErrors([[], ["SKU_MISSING", "SKU_MISSING"]])).toEqual([
      ["ORDER_HAS_ERRORS"],
      ["SKU_MISSING"],
    ]);
  });

  it("splits tags and reads the date of its column", () => {
    const [one] = groupImportRows(
      [{ rowNo: 2, cells: ["1", "S", "1", "vip, gift,vip,", "2026-12-05"] }],
      { reference: 0, sku: 1, quantity: 2, tags: 3, placedDate: 4 },
      { columns: 5, warehouseCountry: "US" },
    );
    expect(one!.rows[0]).toMatchObject({
      tags: ["vip", "gift"],
      placedAt: new Date("2026-12-05T12:00:00Z"),
    });
  });
});

describe("the CSV we write (AC-8)", () => {
  it("defuses a formula and quotes what needs it", () => {
    expect(
      csvLine(["=1+1", "+1 512", "-2", "@x", " =1", "\uff1d1", "a", 'say "hi"', "x,y", "l\nm"]),
    ).toBe(`'=1+1,'+1 512,'-2,'@x,' =1,'\uff1d1,a,"say ""hi""","x,y","l\nm"\r\n`);
  });

  it("reads a defused cell back as it was, and leaves a real apostrophe", () => {
    expect(["'=1+1", "'+1 512", "' =1", "'\uff1d1", "'tis", "O'Neil"].map(unguardCell)).toEqual([
      "=1+1",
      "+1 512",
      " =1",
      "\uff1d1",
      "'tis",
      "O'Neil",
    ]);
  });
});
