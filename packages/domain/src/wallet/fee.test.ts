import { describe, expect, it } from "vitest";
import { topUpFee } from "./fee";

const fee = (amountCents: number, cardFeeBp: number, cardFeeFixedCents: number) =>
  topUpFee(amountCents, { cardFeeBp, cardFeeFixedCents });

describe("topUpFee (spec 0030, AC-9)", () => {
  it("is nothing while both settings are 0", () => {
    for (const amount of [0, 1, 2_500, 10_000_000]) expect(fee(amount, 0, 0)).toBe(0);
  });

  it("is the percentage plus the fixed part: a made up 3% plus 30 cents", () => {
    expect(fee(2_500, 300, 30)).toBe(105);
    expect(fee(2_500, 300, 0)).toBe(75);
    expect(fee(2_500, 0, 30)).toBe(30);
  });

  it("rounds the percentage half up, before the fixed part is added", () => {
    expect(fee(50, 300, 0)).toBe(2); // 1.5
    expect(fee(49, 300, 0)).toBe(1); // 1.47
    expect(fee(51, 300, 0)).toBe(2); // 1.53
    expect(fee(50, 300, 30)).toBe(32);
    // 2.9% of 50 cents is 1.45.
    expect(fee(50, 290, 0)).toBe(1);
  });

  it("is exact at the largest settings", () => {
    expect(fee(10_000_000, 1_000, 1_000)).toBe(1_001_000);
    expect(fee(9_999_995, 1_000, 0)).toBe(1_000_000); // 999,999.5
  });

  it("refuses what is not a whole number from 0 to its limit", () => {
    for (const bad of [-1, 0.5, NaN, Infinity]) {
      expect(() => fee(bad, 300, 30)).toThrow(RangeError);
      expect(() => fee(2_500, bad, 30)).toThrow(RangeError);
      expect(() => fee(2_500, 300, bad)).toThrow(RangeError);
    }
    expect(() => fee(10_000_001, 300, 30)).toThrow(RangeError);
    expect(() => fee(2_500, 1_001, 30)).toThrow(RangeError);
    expect(() => fee(2_500, 300, 1_001)).toThrow(RangeError);
    // The product of these is no longer exact.
    expect(() => fee(5_151_650_042_717_758, 609, 0)).toThrow(RangeError);
  });
});
