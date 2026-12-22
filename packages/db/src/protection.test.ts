import { describe, expect, it } from "vitest";
import {
  createDataProtection,
  DataProtectionError,
  nameTokens,
  normalizePhone,
  normalizePostalCode,
  normalizeText,
} from "./protection";
import { decryptShipTo, encryptShipTo, shipToSearch } from "./ship-to";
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

  it("names an unknown key id without leaking anything", () => {
    const other = createDataProtection({ encryptionKeys: `b:${keyB}`, indexKey });
    expect(() => other.decryptField(dp.encryptField("x", "c"), "c")).toThrow("unknown key id a");
  });

  it.each([
    ["", "no keys"],
    ["a", "kid:base64key"],
    [`a:${keyA},a:${keyB}`, "listed twice"],
    ["a:c2hvcnQ=", "32 bytes"],
  ])("rejects keyring %j", (spec, message) => {
    expect(() => createDataProtection({ encryptionKeys: spec, indexKey })).toThrow(message);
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
    expect(cols.shipToNameBidx).toHaveLength(2);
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
});
