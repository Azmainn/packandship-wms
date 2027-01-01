export interface LayerMarkup {
  /** The percent of the base, rounded half up to a whole cent. */
  percentPartCents: number;
  markupCents: number;
  /** True when the minimum was larger than flat + percent. */
  minApplied: boolean;
}

/**
 * One layer's markup (spec 0029 AC-1): `max(min, flat + percent part)`. Integer math only:
 * at the caps the largest product is about 1.1e13, well inside a safe integer.
 */
export function layerMarkup(input: {
  baseCents: number;
  percentBp: number;
  flatCents: number;
  minCents: number;
}): LayerMarkup {
  const scaled = input.baseCents * input.percentBp + 5_000;
  const percentPartCents = (scaled - (scaled % 10_000)) / 10_000;
  const sum = input.flatCents + percentPartCents;
  const minApplied = input.minCents > sum;
  return { percentPartCents, markupCents: minApplied ? input.minCents : sum, minApplied };
}
