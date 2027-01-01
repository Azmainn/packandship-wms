/** The largest top up and settings the spec allows. The result is exact up to there. */
const AMOUNT_MAX_CENTS = 10_000_000;
const CARD_FEE_BP_MAX = 1_000;
const CARD_FEE_FIXED_MAX_CENTS = 1_000;

/** The two settings of the card fee (spec 0030). Both start at 0, which is no fee. */
export interface CardFee {
  /** A percentage in basis points: 300 is 3%. */
  cardFeeBp: number;
  cardFeeFixedCents: number;
}

/**
 * The fee of a top up in whole cents (AC-9): the percentage of the amount, rounded half up, plus
 * the fixed part. The client pays the amount plus this; the wallet is credited the amount only.
 * The screen shows it with this function and the server's answer wins. Throws a `RangeError`
 * for anything but whole numbers from 0 to their limit, so check a typed amount first.
 */
export function topUpFee(amountCents: number, { cardFeeBp, cardFeeFixedCents }: CardFee): number {
  for (const [value, max] of [
    [amountCents, AMOUNT_MAX_CENTS],
    [cardFeeBp, CARD_FEE_BP_MAX],
    [cardFeeFixedCents, CARD_FEE_FIXED_MAX_CENTS],
  ] as const) {
    if (!Number.isInteger(value) || value < 0 || value > max) {
      throw new RangeError("a fee needs whole numbers from 0 to their limit");
    }
  }
  // Whole numbers all the way, so a half cent is exactly a half.
  return Math.floor((amountCents * cardFeeBp + 5_000) / 10_000) + cardFeeFixedCents;
}
