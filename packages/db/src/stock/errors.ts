/** Bad input to `postStock`: it can never succeed as sent. Names field paths, never values. */
export class StockInputError extends Error {
  readonly code = "STOCK_INPUT_INVALID";
  constructor(readonly fields: readonly string[]) {
    super(`Stock input refused: ${fields.join(", ")}`);
    this.name = "StockInputError";
  }
}

export type StockRefusal =
  | "CLIENT_NOT_FOUND"
  | "CLIENT_ARCHIVED"
  | "CLIENT_SHIPPING_ONLY"
  | "SKU_NOT_FOUND"
  | "SKU_ARCHIVED"
  | "LOCATION_NOT_FOUND"
  | "OPENING_ALREADY_POSTED";

/** The line a refusal is about: its position in the post, from 0, and its product. */
export interface StockLineRef {
  index: number;
  skuId: string;
}

/** The post is well formed but may not happen now. Nothing of it is kept. */
export class StockRefusedError extends Error {
  constructor(
    readonly code: StockRefusal,
    /** None when the refusal is about the client. */
    readonly line?: StockLineRef,
  ) {
    super(`Stock post refused: ${code}`);
    this.name = "StockRefusedError";
  }
}

/** A removal is larger than what is on hand at that location. Nothing of the post is kept. */
export class InsufficientStockError extends Error {
  readonly code = "INSUFFICIENT_STOCK";
  constructor(
    readonly line: StockLineRef,
    readonly onHand: number,
  ) {
    super("Not enough stock on hand");
    this.name = "InsufficientStockError";
  }
}

/** The key was already used for a post with other content. */
export class StockRequestKeyConflictError extends Error {
  readonly code = "STOCK_REQUEST_KEY_CONFLICT";
  constructor() {
    super("This request key was used for another stock post");
    this.name = "StockRequestKeyConflictError";
  }
}
