import { describe, expect, it } from "vitest";
import { normalizeShipTo } from "./address";
import { isInsideArea } from "./area";

describe("isInsideArea (spec 0022 AC-2, AC-3)", () => {
  it.each([
    ["US", "US", true],
    ["CA", "US", false],
    ["CA", "CA", true],
    ["US", "CA", false],
  ])("to %s from a warehouse in %s: %s", (shipTo, warehouse, inside) => {
    expect(isInsideArea(shipTo, warehouse)).toBe(inside);
  });

  it.each(["PR", "gu", "VI", "AS", "MP"])("%s sent as the country is the US", (country) => {
    expect(isInsideArea(normalizeShipTo({ country }).country!, "US")).toBe(true);
  });

  it.each(["FM", "MH", "PW"])("%s sent as the country is another country", (country) => {
    expect(isInsideArea(normalizeShipTo({ country }).country!, "US")).toBe(false);
  });
});
