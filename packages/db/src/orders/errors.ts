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

/** Bad input to `applyOrderCommand`. Names field paths, never values. */
export class OrderCommandInputError extends Error {
  readonly code = "ORDER_INPUT_INVALID";
  constructor(readonly fields: readonly string[]) {
    super(`Order command refused: ${fields.join(", ")}`);
    this.name = "OrderCommandInputError";
  }
}

/** The order changed since the caller read it. Nothing was written. */
export class OrderVersionConflictError extends Error {
  readonly code = "ORDER_VERSION_CONFLICT";
  constructor(readonly currentVersion: number) {
    super(`The order is at version ${currentVersion}`);
    this.name = "OrderVersionConflictError";
  }
}

/** The request key was already used on this order for a different command. */
export class OrderRequestKeyConflictError extends Error {
  readonly code = "ORDER_REQUEST_KEY_CONFLICT";
  constructor() {
    super("This request key was used for another command");
    this.name = "OrderRequestKeyConflictError";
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
