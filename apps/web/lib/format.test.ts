import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime, formatMoney, formatWeight } from "./format";

describe("formatMoney (AC-24)", () => {
  it.each([
    [123456, "$1,234.56"],
    [0, "$0.00"],
    [5, "$0.05"],
    [-500, "-$5.00"],
    [-0, "$0.00"],
    [100000000, "$1,000,000.00"],
  ])("%i cents shows %s", (cents, text) => {
    expect(formatMoney(cents)).toBe(text);
  });

  it("refuses a fraction of a cent", () => {
    expect(() => formatMoney(1.5)).toThrow(RangeError);
  });
});

describe("formatWeight (AC-24)", () => {
  it.each([
    [20, "1 lb 4 oz"],
    [12, "12 oz"],
    [16, "1 lb"],
    [0, "0 oz"],
    [32, "2 lb"],
    [4.25, "4.3 oz"],
    [15.96, "1 lb"],
    [17.04, "1 lb 1 oz"],
    [0.04, "0 oz"],
  ])("%d oz shows %s", (oz, text) => {
    expect(formatWeight(oz)).toBe(text);
  });

  it("refuses a negative or non-finite weight", () => {
    expect(() => formatWeight(-1)).toThrow(RangeError);
    expect(() => formatWeight(Number.NaN)).toThrow(RangeError);
  });
});

describe("dates take the time zone as an input (AC-24)", () => {
  const iso = "2026-12-22T03:04:00Z";

  it("formats a date in the zone given", () => {
    expect(formatDate(iso, "America/New_York")).toBe("Dec 21, 2026");
    expect(formatDate(iso, "UTC")).toBe("Dec 22, 2026");
  });

  it("formats a date and time in the zone given", () => {
    expect(formatDateTime(iso, "America/Los_Angeles")).toBe("Dec 21, 2026, 7:04 PM");
    expect(formatDateTime(iso, "UTC")).toBe("Dec 22, 2026, 3:04 AM");
  });

  it("refuses a value that is not a timestamp", () => {
    expect(() => formatDate("not a date", "UTC")).toThrow(RangeError);
  });
});
