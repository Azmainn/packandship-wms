/** A whole number of 0 or more that JavaScript holds exactly. */
export const isCents = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

export interface LayerMarkup {
  /** The percent of the base, rounded half up to a whole cent. */
  percentPartCents: number;
  markupCents: number;
  /** True when the minimum was larger than flat + percent. */
  minApplied: boolean;
}

/**
 * One layer's markup (spec 0029 AC-1): `max(min, flat + percent part)`. Integer math only:
 * at the caps the largest product is about 1.1e13, well inside a safe integer. Throws for
 * anything but whole numbers of 0 or more, and for a product too large to be exact.
 */
export function layerMarkup(input: {
  baseCents: number;
  percentBp: number;
  flatCents: number;
  minCents: number;
}): LayerMarkup {
  const scaled = input.baseCents * input.percentBp + 5_000;
  const numbers = [input.baseCents, input.percentBp, input.flatCents, input.minCents, scaled];
  if (!numbers.every(isCents)) throw new RangeError("Money math takes whole numbers of 0 or more");
  const percentPartCents = (scaled - (scaled % 10_000)) / 10_000;
  const sum = input.flatCents + percentPartCents;
  const minApplied = input.minCents > sum;
  return { percentPartCents, markupCents: minApplied ? input.minCents : sum, minApplied };
}

/** Whether a stored markup follows from its stored parts. */
export const layerAddsUp = (
  part: { percentPartCents: number; flatCents: number; minCents: number; minApplied: boolean },
  markupCents: number,
): boolean => {
  const sum = part.flatCents + part.percentPartCents;
  return markupCents === Math.max(part.minCents, sum) && part.minApplied === part.minCents > sum;
};
