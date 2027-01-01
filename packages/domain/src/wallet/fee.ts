/** The two settings of the card fee (spec 0030). Both start at 0, which is no fee. */
export interface CardFee {
  /** A percentage in basis points: 300 is 3%. */
  cardFeeBp: number;
  cardFeeFixedCents: number;
}

/**
 * The fee of a top up in whole cents (AC-9): the percentage of the amount, rounded half up, plus
 * the fixed part. The client pays the amount plus this; the wallet is credited the amount only.
 * The screen shows it with this function and the server's answer wins.
 */
export function topUpFee(amountCents: number, { cardFeeBp, cardFeeFixedCents }: CardFee): number {
  for (const value of [amountCents, cardFeeBp, cardFeeFixedCents]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError("a fee is worked out from whole numbers of 0 or more");
    }
  }
  // Whole numbers all the way, so a half cent is exactly a half.
  return Math.floor((amountCents * cardFeeBp + 5_000) / 10_000) + cardFeeFixedCents;
}
