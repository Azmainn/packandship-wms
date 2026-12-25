/** Bad input to `importOrder`: it can never succeed as sent. Names field paths, never values. */
export class ImportInputError extends Error {
  readonly code = "ORDER_INPUT_INVALID";
  constructor(readonly fields: readonly string[]) {
    super(`Order input refused: ${fields.join(", ")}`);
    this.name = "ImportInputError";
  }
}

export type ImportRefusal =
  "STORE_NOT_FOUND" | "SOURCE_STORE_MISMATCH" | "STORE_NOT_ACTIVE" | "CLIENT_ARCHIVED";

/** The order is fine but this store may not take it now. Nothing is kept, so it may be sent again. */
export class ImportRefusedError extends Error {
  constructor(readonly code: ImportRefusal) {
    super(`Order refused: ${code}`);
    this.name = "ImportRefusedError";
  }
}

/** No such order in this scope: unknown, another org's and a hidden client's look the same. */
export class OrderNotFoundError extends Error {
  readonly code = "ORDER_NOT_FOUND";
  constructor() {
    super("Order not found");
    this.name = "OrderNotFoundError";
  }
}
