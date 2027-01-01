/**
 * The package of an order (spec 0031): one place says which sizes and weights are valid, what
 * the app fills in by itself and when a package is ready. The form, the routes and later the
 * rates all use these rules. The database checks signs and shapes only.
 */

/** The widest of the carriers sold (AC-9). One service may take less: the provider says so. */
export const PACKAGE_LIMITS = {
  /** 150 lb. */
  weightOz: 2400,
  longestSideIn: 108,
  /** The longest side plus twice the sum of the other two. */
  lengthPlusGirthIn: 165,
} as const;

/** Why a saved package is not ready. Worked out on every read, never stored. */
export const PACKAGE_PROBLEMS = ["size_missing", "weight_missing", "items_changed"] as const;
export type PackageProblem = (typeof PACKAGE_PROBLEMS)[number];

export const PACKAGE_PROBLEM_LABELS: Record<PackageProblem, string> = {
  size_missing: "Needs a size",
  weight_missing: "Needs a weight",
  items_changed: "Check the package",
};

/** What a person is told and may ignore (AC-10). Never a reason to refuse a save. */
export const PACKAGE_WARNINGS = ["below_products_total"] as const;

/** `products`: worked out from the order's products and the empty box. `typed`: by a person. */
export const WEIGHT_SOURCES = ["products", "typed"] as const;
export type WeightSource = (typeof WEIGHT_SOURCES)[number];

/** `hand`: saved on its own order. `apply`: by "Apply to selected orders". */
export const PACKAGE_SET_BY = ["hand", "apply"] as const;
export type PackageSetBy = (typeof PACKAGE_SET_BY)[number];

export interface PackageSize {
  lengthIn: number;
  widthIn: number;
  heightIn: number;
}

/** What is typed or stored. Null is not given yet. */
export interface PackageValues {
  lengthIn: number | null;
  widthIn: number | null;
  heightIn: number | null;
  weightOz: number | null;
}

/** Why a size or a weight is refused. */
export type PackageRefusal =
  | "size_incomplete"
  | "size_not_positive"
  | "size_decimals"
  | "side_too_long"
  | "girth_too_large"
  | "weight_not_positive"
  | "weight_decimals"
  | "weight_too_heavy";

/** Hundredths as a whole number, so sums and limits are exact. */
const hundredths = (value: number) => Math.round(value * 100);

/** At most 2 decimals; a third is refused, never rounded. */
export const hasTwoDecimals = (value: number): boolean => Number(value.toFixed(2)) === value;

/** Every reason a size is refused; none when it is fine. */
export function sizeRefusals(size: PackageSize): PackageRefusal[] {
  const sides = [size.lengthIn, size.widthIn, size.heightIn];
  // `NaN > 0` is false, so a field that is not a number is refused here.
  if (!sides.every((side) => side > 0)) return ["size_not_positive"];
  if (!sides.every(hasTwoDecimals)) return ["size_decimals"];
  const [longest = 0, ...others] = sides.map(hundredths).sort((a, b) => b - a);
  const girth = 2 * others.reduce((sum, side) => sum + side, 0);
  const refusals: PackageRefusal[] = [];
  if (longest > hundredths(PACKAGE_LIMITS.longestSideIn)) refusals.push("side_too_long");
  if (longest + girth > hundredths(PACKAGE_LIMITS.lengthPlusGirthIn)) {
    refusals.push("girth_too_large");
  }
  return refusals;
}

function weightRefusals(weightOz: number): PackageRefusal[] {
  if (!(weightOz > 0)) return ["weight_not_positive"];
  if (!hasTwoDecimals(weightOz)) return ["weight_decimals"];
  return weightOz > PACKAGE_LIMITS.weightOz ? ["weight_too_heavy"] : [];
}

/** The three sizes, null when none is given, or `incomplete` when only some are. */
function sizeOf({ lengthIn, widthIn, heightIn }: PackageValues): PackageSize | null | "incomplete" {
  if (lengthIn !== null && widthIn !== null && heightIn !== null) {
    return { lengthIn, widthIn, heightIn };
  }
  return lengthIn === null && widthIn === null && heightIn === null ? null : "incomplete";
}

export type PackageCheck =
  | { ok: true; problems: PackageProblem[] }
  | { ok: false; code: "PACKAGE_OUT_OF_RANGE"; refusals: PackageRefusal[] };

/**
 * Whether these values may be saved (AC-9), and what is still missing when they may. A weight
 * below the products' total is never refused here: see `isBelowProductsTotal`.
 */
export function checkPackage(values: PackageValues): PackageCheck {
  const size = sizeOf(values);
  const refusals: PackageRefusal[] = [];
  if (size === "incomplete") refusals.push("size_incomplete");
  else if (size) refusals.push(...sizeRefusals(size));
  if (values.weightOz !== null) refusals.push(...weightRefusals(values.weightOz));
  if (refusals.length > 0) return { ok: false, code: "PACKAGE_OUT_OF_RANGE", refusals };

  const problems: PackageProblem[] = [];
  if (size === null) problems.push("size_missing");
  if (values.weightOz === null) problems.push("weight_missing");
  return { ok: true, problems };
}

/**
 * Whether a saved package is ready (AC-9, AC-15). `savedFor` is the items key stored with it,
 * `itemsNow` the key of the order's live lines. Values that could no longer be saved (a limit
 * that went down) are never ready.
 */
export function packageReadiness(
  values: PackageValues,
  { savedFor, itemsNow }: { savedFor: string; itemsNow: string },
): { ready: boolean; problems: PackageProblem[] } {
  const check = checkPackage(values);
  const problems = check.ok ? [...check.problems] : [];
  if (savedFor !== itemsNow) problems.push("items_changed");
  return { ready: check.ok && problems.length === 0, problems };
}

/** A live line of an order, with its product's weight. */
export interface PackageLine {
  lineId: string;
  /** Null when no product is matched to the line. */
  skuId: string | null;
  quantity: number;
  weightOz: number | null;
}

/**
 * The products' total in HUNDREDTHS of an ounce. Null (unknown) when a line has no product, a
 * product has no weight, or there is no line.
 */
export function productsWeight(
  lines: readonly Pick<PackageLine, "skuId" | "quantity" | "weightOz">[],
): number | null {
  if (lines.length === 0) return null;
  let total = 0;
  for (const { skuId, quantity, weightOz } of lines) {
    if (skuId === null || weightOz === null) return null;
    total += hundredths(weightOz) * quantity;
  }
  return total;
}

/** The weight that is filled in, in ounces: the products plus the empty box (AC-6). */
export function filledWeightOz(
  productsWeightOz: number | null,
  tareWeightOz: number,
): number | null {
  if (productsWeightOz === null) return null;
  return (hundredths(productsWeightOz) + hundredths(tareWeightOz)) / 100;
}

/** AC-10: a warning for staff and clients alike, and never a reason to block a save. */
export const isBelowProductsTotal = (
  weightOz: number | null,
  productsWeightOz: number | null,
): boolean =>
  weightOz !== null &&
  productsWeightOz !== null &&
  hundredths(weightOz) < hundredths(productsWeightOz);

/**
 * The products and quantities of an order as one text (AC-15): quantities summed per product,
 * sorted by product id, as `id:quantity` joined by commas. A line with no product adds its own
 * line id, so such an order equals no other. `packages/db` stores a hash of this text.
 */
export function itemsSignatureText(
  lines: readonly Pick<PackageLine, "lineId" | "skuId" | "quantity">[],
): string {
  const quantities = new Map<string, number>();
  for (const { lineId, skuId, quantity } of lines) {
    const key = skuId ?? lineId;
    quantities.set(key, (quantities.get(key) ?? 0) + quantity);
  }
  return [...quantities]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, quantity]) => `${id}:${quantity}`)
    .join(",");
}
