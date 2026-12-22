import { describe, expect, it } from "vitest";
import {
  clientCreateInputSchema,
  isValidClientCode,
  normalizeClientCode,
  suggestClientCode,
} from "./code";

const issues = (body: unknown) => {
  const r = clientCreateInputSchema.safeParse(body);
  return r.success ? [] : r.error.issues.map((i) => i.path.join("."));
};

describe("client code rule (spec 0009 AC-2)", () => {
  it("normalizes by trimming and capitals", () => {
    expect(normalizeClientCode("  ab-1 ")).toBe("AB-1");
    expect(normalizeClientCode("Acme")).toBe("ACME");
  });

  it("only ASCII letters become capitals; others stay and fail", () => {
    expect(normalizeClientCode("ıd")).toBe("ıD");
    expect(isValidClientCode(normalizeClientCode("ıd"))).toBe(false);
    expect(normalizeClientCode("ﬀ")).toBe("ﬀ");
    expect(isValidClientCode(normalizeClientCode("straße"))).toBe(false);
  });

  it.each(["AB", "A1", "AB-1", "12", "A-B", "ABCDEFGHIJKL", "A--B"])("accepts %s", (code) => {
    expect(isValidClientCode(code)).toBe(true);
  });

  it.each(["", "A", "-AB", "AB-", "A B", "ABCDEFGHIJKLM", "ab", "AB_1", "AB.1", "ÄB", "AB\n"])(
    "refuses %j",
    (code) => {
      expect(isValidClientCode(code)).toBe(false);
    },
  );
});

describe("suggestClientCode", () => {
  it("keeps letters and digits in capitals, first 6", () => {
    expect(suggestClientCode("Acme Tees")).toBe("ACMETE");
    expect(suggestClientCode("Bolt")).toBe("BOLT");
    expect(suggestClientCode("3M & Co.")).toBe("3MCO");
    expect(suggestClientCode("a-b-c-d-e-f-g-h")).toBe("ABCDEF");
  });

  it("drops other letters rather than mapping them", () => {
    expect(suggestClientCode("Café Ölmühle")).toBe("CAFLMH");
    expect(suggestClientCode("ıı")).toBeNull();
  });

  it("suggests nothing when fewer than 2 remain", () => {
    expect(suggestClientCode("")).toBeNull();
    expect(suggestClientCode("X")).toBeNull();
    expect(suggestClientCode("  - & !")).toBeNull();
    expect(suggestClientCode("é")).toBeNull();
  });

  it("every suggestion holds the rule", () => {
    for (const name of ["Acme Tees", "3M & Co.", "ab", "Z9 Shop", "0000000"]) {
      const code = suggestClientCode(name);
      expect(code === null || isValidClientCode(code), name).toBe(true);
    }
  });
});

describe("clientCreateInputSchema", () => {
  it("trims the name, normalizes the code", () => {
    expect(clientCreateInputSchema.parse({ name: "  Acme Tees ", code: " ab-1 " })).toEqual({
      name: "Acme Tees",
      code: "AB-1",
    });
  });

  it("names of 1 and 120 characters pass; 0 (after trim) and 121 fail", () => {
    expect(issues({ name: "A", code: "AB" })).toEqual([]);
    expect(issues({ name: "x".repeat(120), code: "AB" })).toEqual([]);
    expect(issues({ name: "", code: "AB" })).toEqual(["name"]);
    expect(issues({ name: "   ", code: "AB" })).toEqual(["name"]);
    expect(issues({ name: "x".repeat(121), code: "AB" })).toEqual(["name"]);
  });

  it.each([
    "Nul\u0000here",
    "\u200b\u200b",
    "Two\nlines",
    "Tab\there",
    "Private\ue000",
    "Acme\u2028Tees",
    "Acme\u2029Tees",
  ])("refuses name %j (control, zero width or private use characters)", (name) => {
    expect(issues({ name, code: "AB" })).toEqual(["name"]);
  });

  it("keeps names in any script, with accents and emoji", () => {
    for (const name of ["Société Générale", "東京ストア", "Acme & Sons 🚀", "O'Neil-Smith"]) {
      expect(issues({ name, code: "AB" }), name).toEqual([]);
    }
  });

  it.each(["A", "-AB", "AB-", "A B", "ABCDEFGHIJKLM", "", "AB_1"])("refuses code %j", (code) => {
    expect(issues({ name: "Acme", code })).toEqual(["code"]);
  });

  it("refuses any other key", () => {
    for (const extra of ["orgId", "warehouseId", "status", "clientId"]) {
      const r = clientCreateInputSchema.safeParse({ name: "Acme", code: "AB", [extra]: "x" });
      expect(r.success, extra).toBe(false);
    }
  });

  it("refuses missing or non string fields", () => {
    expect(issues({ code: "AB" })).toEqual(["name"]);
    expect(issues({ name: "Acme" })).toEqual(["code"]);
    expect(issues({ name: 1, code: ["AB"] }).sort()).toEqual(["code", "name"]);
    expect(clientCreateInputSchema.safeParse(null).success).toBe(false);
  });
});
