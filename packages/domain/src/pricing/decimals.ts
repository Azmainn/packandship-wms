import { z } from "zod";

/**
 * Ounces and inches travel as decimal text with at most two places, as Postgres `numeric`
 * gives them, and are compared as whole hundredths, so 16.00 and 16.01 never blur.
 */

/** Above zero; at most 8 digits before the point, as `numeric(10,2)` holds. */
export const measureText = z
  .string()
  .regex(/^(?=.*[1-9])\d{1,8}(?:\.\d{1,2})?$/, "Use a number above 0 with at most 2 decimals");

/** Only for text `measureText` accepted. */
export function toHundredths(text: string): bigint {
  const [whole = "0", part = ""] = text.split(".");
  return BigInt(whole) * 100n + BigInt(part.padEnd(2, "0"));
}

/** Always two places, so equal amounts are equal text. */
export const fromHundredths = (value: bigint): string =>
  `${value / 100n}.${(value % 100n).toString().padStart(2, "0")}`;

export const canonicalMeasure = (text: string): string => fromHundredths(toHundredths(text));
