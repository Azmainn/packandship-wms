import { fromHundredths, toHundredths } from "./decimals";
import type { WeightRules } from "./document";

export const WEIGHT_SOURCES = ["carrier", "package", "dimensional"] as const;
export type WeightSource = (typeof WEIGHT_SOURCES)[number];

export interface PackageWeight {
  /** The carrier's own billable weight, when its answer has one. */
  carrierBillableOz: string | null;
  packageOz: string;
  /** All three, or none. */
  lengthIn: string | null;
  widthIn: string | null;
  heightIn: string | null;
}

export type BandWeight =
  | {
      ok: true;
      bandOz: string;
      source: WeightSource;
      /** Only when it was worked out. */
      dimensionalOz: string | null;
      /** The rules version that decided; none when the carrier's weight did. */
      weightRuleVersionId: string | null;
    }
  | { ok: false; reason: "NO_WEIGHT_RULE" | "NO_DIMENSIONS" };

/** The weight that picks the band, the same for both layers (spec 0029 AC-7). */
export function bandWeight(
  service: string,
  weight: PackageWeight,
  weightRules: { versionId: string; rules: WeightRules } | null,
): BandWeight {
  if (weight.carrierBillableOz !== null) {
    return {
      ok: true,
      bandOz: fromHundredths(toHundredths(weight.carrierBillableOz)),
      source: "carrier",
      dimensionalOz: null,
      weightRuleVersionId: null,
    };
  }
  // `hasOwn`: a service code such as "constructor" must not find an inherited value.
  const rule =
    weightRules && Object.hasOwn(weightRules.rules.services, service)
      ? weightRules.rules.services[service]
      : undefined;
  if (!weightRules || !rule) return { ok: false, reason: "NO_WEIGHT_RULE" };

  const packageWeight = toHundredths(weight.packageOz);
  const byPackage: BandWeight = {
    ok: true,
    bandOz: fromHundredths(packageWeight),
    source: "package",
    dimensionalOz: null,
    weightRuleVersionId: weightRules.versionId,
  };
  if (rule.kind === "none") return byPackage;
  if (weight.lengthIn === null || weight.widthIn === null || weight.heightIn === null) {
    return { ok: false, reason: "NO_DIMENSIONS" };
  }

  // Three sizes in hundredths of an inch: a millionth of a cubic inch each.
  const volume =
    toHundredths(weight.lengthIn) * toHundredths(weight.widthIn) * toHundredths(weight.heightIn);
  if (rule.appliesOverCubicIn !== null && volume <= BigInt(rule.appliesOverCubicIn) * 1_000_000n) {
    return byPackage;
  }
  // Pounds × 16 ounces × 100 hundredths, rounded up once, at the end.
  const divisor = 1_000_000n * BigInt(rule.divisor);
  const dimensional = (volume * 1_600n + divisor - 1n) / divisor;
  const dimensionalOz = fromHundredths(dimensional);
  return dimensional > packageWeight
    ? { ...byPackage, bandOz: dimensionalOz, source: "dimensional", dimensionalOz }
    : { ...byPackage, dimensionalOz };
}
