import { describe, expect, it } from "vitest";
import {
  ADDRESS_PROBLEM_LABELS,
  ADDRESS_PROBLEMS,
  checkAddress,
  normalizeShipTo,
  type RawShipTo,
  SHIP_TO_REGIONS,
} from "./address";

const good: RawShipTo = {
  name: "Jane Smith",
  address1: "1 Main St",
  city: "Austin",
  region: "TX",
  postalCode: "78701",
  country: "US",
};
const problems = (over: RawShipTo) => checkAddress(normalizeShipTo({ ...good, ...over }), "US");

/** 50 states, DC, 5 territories, 3 freely associated states, 3 military codes. */
const CODES = (
  "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ " +
  "NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC AS GU MP PR VI FM MH PW AA AE AP"
).split(" ");

describe("normalizeShipTo (spec 0013 AC-5)", () => {
  it("trims every field and turns an empty value into none", () => {
    expect(
      normalizeShipTo({
        ...good,
        name: "  Jane Smith ",
        company: "   ",
        address2: "",
        phone: " 1 ",
      }),
    ).toEqual({
      ...good,
      company: null,
      address2: null,
      email: null,
      phone: "1",
    });
  });

  it.each(["us", "USA", "usa", "United States", "united states of america "])(
    "writes country %s as US",
    (country) => expect(normalizeShipTo({ country }).country).toBe("US"),
  );

  it.each([
    ["tx", "TX"],
    ["Texas", "TX"],
    ["nEW yORK", "NY"],
    ["District of Columbia", "DC"],
    ["puerto rico", "PR"],
    ["Ontario", "ONTARIO"],
    // Not an own key of the table, so never a state.
    ["constructor", "CONSTRUCTOR"],
  ])("writes region %s as %s", (region, expected) =>
    expect(normalizeShipTo({ region }).region).toBe(expected),
  );

  it("writes a 9 digit ZIP with its hyphen and leaves others alone", () => {
    const zip = (postalCode: string) => normalizeShipTo({ postalCode }).postalCode;
    expect(zip("787010001")).toBe("78701-0001");
    expect(zip("78701-0001")).toBe("78701-0001");
    expect(zip(" 78701 ")).toBe("78701");
    expect(zip("7870")).toBe("7870");
    // With a space or an en dash, as people write it.
    expect([zip("78701 0001"), zip("78701\u20130001")]).toEqual(["78701-0001", "78701-0001"]);
    expect([zip("78701\u00a00001"), zip("78701\u20110001")]).toEqual(["78701-0001", "78701-0001"]);
    expect(zip("78701  0001")).toBe("78701  0001");
  });

  it("drops the marks nobody can see, so a pasted address is complete, or truly empty", () => {
    const marked = (text: string) => `\u202a\u200b ${text}\u200d\u202c\ufeff`;
    const pasted = Object.fromEntries(
      Object.entries(good).map(([field, text]) => [field, marked(String(text))]),
    );
    expect(normalizeShipTo(pasted)).toEqual(normalizeShipTo(good));
    expect(normalizeShipTo({ city: "Aus\u200btin", postalCode: "787\u206001" })).toMatchObject({
      city: "Austin",
      postalCode: "78701",
    });
    for (const nothing of ["\u200b", " \u200e \u2069", "\u200d\u200c", "\u00ad"]) {
      expect(problems({ city: nothing })).toEqual(["city_missing"]);
    }
  });

  it.each(["\u3164", "\u2800", "\u180e", "\ufe0f", "\u034f"])(
    "a field of nothing but %j is empty; beside real text the mark stays",
    (mark) => {
      for (const nothing of [mark, ` ${mark}${mark}\u200b `]) {
        expect(problems({ name: nothing, city: nothing })).toEqual([
          "name_missing",
          "city_missing",
        ]);
      }
      // Part of how some names are written, so never taken out of one.
      for (const name of [`Ana${mark}Li`, `Ana${mark}`]) {
        expect(normalizeShipTo({ name }).name).toBe(name);
      }
    },
  );

  it("keeps a joiner between two letters, where it changes how a name is written", () => {
    const name = "\u0639\u0644\u06cc\u200c\u0631\u0636\u0627";
    expect(normalizeShipTo({ name }).name).toBe(name);
  });

  it("changes nothing the second time", () => {
    for (const raw of [
      { ...good, region: "texas", postalCode: "787010001" },
      { ...good, city: "\u200d \u200bAustin \u200c\u200e " },
    ]) {
      const once = normalizeShipTo(raw);
      expect(normalizeShipTo(once)).toEqual(once);
    }
  });
});

describe("checkAddress (spec 0013 AC-5)", () => {
  it("accepts a complete address, with no phone or email", () => {
    expect(problems({})).toEqual([]);
    expect(problems({ name: null, company: "Acme" })).toEqual([]);
    expect(problems({ postalCode: "787010001" })).toEqual([]);
  });

  it.each<[RawShipTo, string]>([
    [{ name: " " }, "name_missing"],
    [{ address1: "" }, "address1_missing"],
    [{ city: undefined }, "city_missing"],
    [{ region: null }, "region_missing"],
    [{ region: "ZZ" }, "region_invalid"],
    [{ region: "constructor" }, "region_invalid"],
    [{ postalCode: "" }, "postal_code_missing"],
    [{ postalCode: "7870" }, "postal_code_invalid"],
    [{ postalCode: "78701-1" }, "postal_code_invalid"],
  ])("%j gives %s", (over, code) => expect(problems(over)).toEqual([code]));

  it("lists every problem of an address, and never not_checked or country_not_us", () => {
    expect(checkAddress(normalizeShipTo({}), "US")).toEqual([
      "name_missing",
      "address1_missing",
      "city_missing",
      "region_missing",
      "postal_code_missing",
    ]);
    expect(ADDRESS_PROBLEMS).toEqual(expect.arrayContaining(["not_checked", "country_not_us"]));
  });

  it("spec 0022 AC-3: an address in another country has no problem, however it is written", () => {
    expect(problems({ region: "ON", postalCode: "K1A 0B1", country: "CA" })).toEqual([]);
    expect(checkAddress(normalizeShipTo({ country: "FM" }), "US")).toEqual([]);
    expect(checkAddress(normalizeShipTo(good), "CA")).toEqual([]);
  });

  it.each(["PR", "GU", "VI", "AS", "MP"])(
    "spec 0022 AC-3: %s sent as the country is that state of the US",
    (code) => {
      for (const region of [undefined, code, "San Juan"]) {
        const shipTo = normalizeShipTo({ ...good, region, country: ` ${code.toLowerCase()} ` });
        expect(shipTo).toMatchObject({ country: "US", region: code });
        expect(checkAddress(shipTo, "US")).toEqual([]);
      }
    },
  );

  it("knows exactly the 62 USPS codes", () => {
    expect(new Set(CODES).size).toBe(62);
    const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
    const accepted = letters
      .flatMap((a) => letters.map((b) => a + b))
      .filter((region) => problems({ region }).length === 0);
    expect(accepted).toEqual([...CODES].sort());
  });
});

describe("what a form and a list show (spec 0016 AC-23)", () => {
  it("has one label for each address problem, and no other", () => {
    expect(ADDRESS_PROBLEM_LABELS).toEqual({
      name_missing: "Name or company is missing",
      address1_missing: "Street address is missing",
      city_missing: "City is missing",
      region_missing: "State is missing",
      region_invalid: "State is not a US state code",
      postal_code_missing: "ZIP code is missing",
      postal_code_invalid: "ZIP code is not valid",
      country_not_us: "Country is not the United States",
      not_checked: "Address was never checked",
    });
    expect(Object.keys(ADDRESS_PROBLEM_LABELS)).toEqual([...ADDRESS_PROBLEMS]);
  });

  it("offers the 62 state codes, each with a name that means the same code", () => {
    expect(SHIP_TO_REGIONS.map((r) => r.code).sort()).toEqual([...CODES].sort());
    for (const { code, name } of SHIP_TO_REGIONS) {
      expect(normalizeShipTo({ region: name }).region, name).toBe(code);
    }
    expect(SHIP_TO_REGIONS).toContainEqual({ code: "DC", name: "District of Columbia" });
  });
});
