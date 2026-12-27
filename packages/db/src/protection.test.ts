import { describe, expect, it } from "vitest";
import {
  createDataProtection,
  DataKeyError,
  DataProtectionError,
  nameTokens,
  normalizePhone,
  normalizePostalCode,
  normalizeText,
} from "./protection";
import type { CustomerSearchKeys, ShipTo } from "./ship-to";
import { customerSearchKeys, decryptShipTo, encryptShipTo, shipToSearch } from "./ship-to";
import { testKey } from "./testing";

const ORG_A = "00000000-0000-4000-8000-00000000000a";
const ORG_B = "00000000-0000-4000-8000-00000000000b";
const keyA = testKey();
const keyB = testKey();
const indexKey = testKey();

describe("field encryption (AC-6)", () => {
  const dp = createDataProtection({ encryptionKeys: `a:${keyA}`, indexKey });

  it("round trips and never stores the plain value", () => {
    const stored = dp.encryptField("jane@example.com", "ctx");
    expect(stored).toMatch(/^v1:a:[A-Za-z0-9+/=]+$/);
    expect(stored).not.toContain("jane");
    expect(dp.decryptField(stored, "ctx")).toBe("jane@example.com");
  });

  it("uses a fresh IV, so equal values encrypt differently", () => {
    expect(dp.encryptField("x", "ctx")).not.toBe(dp.encryptField("x", "ctx"));
  });

  it("refuses a value moved to another context (field or org)", () => {
    const stored = dp.encryptField("secret", "org-a:email");
    expect(() => dp.decryptField(stored, "org-b:email")).toThrow(DataProtectionError);
  });

  it("refuses a tampered value", () => {
    const stored = dp.encryptField("secret", "ctx");
    const flipped = stored.slice(0, -2) + (stored.at(-2) === "A" ? "B" : "A") + stored.at(-1);
    expect(() => dp.decryptField(flipped, "ctx")).toThrow(DataProtectionError);
  });

  it("reads values written under an older key after rotation", () => {
    const old = dp.encryptField("old value", "ctx");
    const rotated = createDataProtection({ encryptionKeys: `b:${keyB},a:${keyA}`, indexKey });
    expect(rotated.activeKeyId).toBe("b");
    expect(rotated.decryptField(old, "ctx")).toBe("old value");
    expect(rotated.encryptField("new", "ctx")).toMatch(/^v1:b:/);
  });

  it("says what went wrong as a code, so nobody reads the text", () => {
    const codeOf = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        return (error as DataProtectionError).code;
      }
      return "none";
    };
    const stored = dp.encryptField("x", "c");
    const other = createDataProtection({ encryptionKeys: `b:${keyB}`, indexKey });
    expect(codeOf(() => dp.decryptField(stored, "elsewhere"))).toBe("DECRYPTION_FAILED");
    expect(codeOf(() => other.decryptField(stored, "c"))).toBe("UNKNOWN_KEY_ID");
    expect(codeOf(() => dp.decryptField("plain", "c"))).toBe("NOT_ENCRYPTED");
    expect(codeOf(() => dp.decryptField("v1:a:AAAA", "c"))).toBe("NOT_ENCRYPTED");
    expect(codeOf(() => createDataProtection({ encryptionKeys: "", indexKey }))).toBe("BAD_KEY");
  });

  it("names an unknown key id without leaking anything", () => {
    const other = createDataProtection({ encryptionKeys: `b:${keyB}`, indexKey });
    expect(() => other.decryptField(dp.encryptField("x", "c"), "c")).toThrow("unknown key id a");
  });

  it.each([
    ["empty", "", "DATA_ENCRYPTION_KEYS holds no keys"],
    ["no key id", keyA, "DATA_ENCRYPTION_KEYS entry 1 must be kid:base64key"],
    ["a key id twice", `a:${keyA},a:${keyB}`, "entry 2 has a key id that is listed twice"],
    ["a short key", "a:c2hvcnQ=", "entry 1 must be 32 bytes, base64 encoded"],
    ["31 bytes", `a:${Buffer.alloc(31, 7).toString("base64")}`, "entry 1 must be 32 bytes"],
    ["no padding", `a:${keyA},b:${keyB.replace("=", "")}`, "entry 2 must be 32 bytes"],
    ["base64url", `a:${"_".repeat(43)}=`, "entry 1 must be 32 bytes"],
  ])("rejects a keyring with %s, without a part of it in the error", (_, spec, message) => {
    try {
      createDataProtection({ encryptionKeys: spec, indexKey });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(DataKeyError);
      expect(String(e)).toContain(message);
      for (const key of [keyA, keyB, "c2hvcnQ"]) expect(String(e)).not.toContain(key.slice(0, 7));
    }
  });

  it("rejects an index key that is also an encryption key, the active one or an older one", () => {
    for (const encryptionKeys of [`a:${indexKey}`, `b:${keyB},a:${indexKey}`]) {
      expect(() => createDataProtection({ encryptionKeys, indexKey })).toThrow(
        /^DATA_INDEX_KEY must differ from every encryption key$/,
      );
    }
  });

  it("rejects a bad index key without echoing it", () => {
    try {
      createDataProtection({ encryptionKeys: `a:${keyA}`, indexKey: "not-a-key" });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).not.toContain("not-a-key");
    }
  });
});

describe("normalizers", () => {
  it("normalizes text, names, phones and postal codes", () => {
    expect(normalizeText("  José   ÁLVAREZ ")).toBe("jose alvarez");
    expect(nameTokens("Jane  O'Neil-Smith jane")).toEqual(["jane", "o", "neil", "smith"]);
    expect(normalizePhone("+1 (212) 555-0100")).toBe("2125550100");
    expect(normalizePhone("212.555.0100")).toBe("2125550100");
    expect(normalizePostalCode("10001-1234", "US")).toBe("10001");
    expect(normalizePostalCode("sw1a 1aa", "GB")).toBe("SW1A1AA");
  });
});

describe("ship to columns (AC-6, AC-12)", () => {
  const dp = createDataProtection({ encryptionKeys: `a:${keyA}`, indexKey });
  const OWNER = { orgId: ORG_A, orderId: "0193b3a0-0000-7000-8000-0000000000c1" };
  const shipTo = {
    name: "Jane Smith",
    company: "Acme",
    address1: "1 Main St",
    address2: null,
    city: "New York",
    region: "NY",
    postalCode: "10001-1234",
    email: "Jane@Example.com",
    phone: "212-555-0100",
  };

  it("encrypts every field, keeps country plain, and decrypts back", () => {
    const cols = encryptShipTo(dp, OWNER, shipTo);
    const plain = JSON.stringify(cols);
    for (const v of [
      "Jane Smith",
      "1 Main St",
      "New York",
      "10001-1234",
      "Jane@Example.com",
      "212-555-0100",
    ]) {
      expect(plain).not.toContain(v);
    }
    expect(cols.shipToAddress2Enc).toBeNull();
    expect(cols.shipToCountry).toBe("US");
    expect(decryptShipTo(dp, OWNER, cols)).toEqual({ ...shipTo, country: "US" });
  });

  it("builds search hashes that match staff search terms", () => {
    const cols = encryptShipTo(dp, OWNER, shipTo);
    expect(cols.shipToNameBidx).toHaveLength(3); // jane, smith and the company's acme
    expect(cols.shipToNameBidx).toContain(shipToSearch.nameWord(dp, ORG_A, "SMITH"));
    expect(cols.shipToNameBidx).toContain(shipToSearch.nameWord(dp, ORG_A, "jane"));
    expect(cols.shipToEmailBidx).toBe(shipToSearch.email(dp, ORG_A, "jane@example.com"));
    expect(cols.shipToPhoneBidx).toBe(shipToSearch.phone(dp, ORG_A, "+1 212 555 0100"));
    expect(cols.shipToPostalCodeBidx).toBe(shipToSearch.postalCode(dp, ORG_A, "10001"));
    expect(cols.shipToCityBidx).toBe(shipToSearch.city(dp, ORG_A, "new york"));
  });

  it("hashes the same value differently in another org", () => {
    expect(shipToSearch.email(dp, ORG_A, "a@b.co")).not.toBe(
      shipToSearch.email(dp, ORG_B, "a@b.co"),
    );
  });

  it("refuses to decrypt a row as another org's or another order's", () => {
    const cols = encryptShipTo(dp, OWNER, shipTo);
    for (const other of [
      { ...OWNER, orgId: ORG_B },
      { ...OWNER, orderId: ORG_B },
    ])
      expect(() => decryptShipTo(dp, other, cols)).toThrow(DataProtectionError);
  });

  // Spec 0020, "Search test table": what is stored, what is typed, whether it is found.
  const name = "Jane O'Neil-Smith";
  const both = { name: "Jane Doe", company: "Northwind Traders" };
  const phone = "(512) 555-0100";
  it.each<[ShipTo, string, boolean]>([
    [{ name }, "smith", true],
    [{ name }, "SMITH", true],
    [{ name }, "jane smith", true],
    [{ name }, "o neil", true],
    [{ name }, "smi", false],
    [{ name }, "jane miller", false],
    [{ name: "José Álvarez" }, "jose alvarez", true],
    [{ company: "Northwind Traders LLC" }, "northwind", true],
    [{ company: "Northwind Traders LLC" }, "traders llc", true],
    [both, "jane northwind", true],
    [{ email: "Jane.Doe@Example.com" }, " jane.doe@example.com", true],
    [{ phone }, "512-555-0100", true],
    [{ phone }, "+1 512 555 0100", true],
    [{ phone }, "15125550100", true],
    [{ phone }, "555-0100", false],
    [{ postalCode: "78701-1234" }, "78701", true],
    [{ postalCode: "78701-1234" }, "78701 1234", true],
    [{ postalCode: "78701-1234" }, "787011234", true],
    [{ city: "New  York" }, "new york", true],
    [{ city: "New  York" }, "NEW YORK", true],
    [{ city: "New York" }, "york", false],
  ])("spec 0020 AC-11: %j searched by %j is found: %s", (stored, typed, found) => {
    const cols = encryptShipTo(dp, OWNER, stored);
    const finds = (orgId: string) => {
      const keys = customerSearchKeys(dp, orgId, typed);
      return (
        (keys.email !== null && keys.email === cols.shipToEmailBidx) ||
        (keys.phone !== null && keys.phone === cols.shipToPhoneBidx) ||
        (keys.postalCode !== null && keys.postalCode === cols.shipToPostalCodeBidx) ||
        (keys.city !== null && keys.city === cols.shipToCityBidx) ||
        (keys.nameWords.length > 0 && keys.nameWords.every((k) => cols.shipToNameBidx.includes(k)))
      );
    };
    expect(finds(ORG_A)).toBe(found);
    expect(finds(ORG_B)).toBe(false);
  });

  it.each<[string, (keyof CustomerSearchKeys)[]]>([
    ["", []],
    ["  ", []],
    ["#1001", []],
    ["123456", []], // too short for a phone number, too long for a ZIP code
    ["1234567890123456", []],
    ["78701", ["postalCode"]],
    ["5550100", ["phone"]],
    ["787011234", ["phone", "postalCode"]],
    ["78701--1234", ["phone"]],
    ["PS-000123", ["city", "nameWords"]],
    ["a@b.co", ["email"]],
    ["jane a@b.co", []],
    ["a b c d e f g h", ["city", "nameWords"]],
    ["a b c d e f g h i", ["city"]],
  ])("spec 0020 AC-11: %j is tried as %j", (typed, kinds) => {
    const keys = customerSearchKeys(dp, ORG_A, typed);
    const tried = Object.entries(keys).filter(([, v]) => v !== null && v.length > 0);
    expect(tried.map(([k]) => k).sort()).toEqual([...kinds].sort());
  });

  it("spec 0020 AC-14: a word that name and company share is stored once", () => {
    const cols = encryptShipTo(dp, OWNER, { name: "Jane Doe", company: "Doe Goods" });
    expect(cols.shipToNameBidx).toHaveLength(3);
    expect(encryptShipTo(dp, OWNER, {}).shipToNameBidx).toEqual([]);
  });
});
