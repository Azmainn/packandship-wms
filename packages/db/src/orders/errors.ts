import type { AddressProblem } from "@pns/domain";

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

/** Bad input to `applyOrderCommand` or `changeOrderLines`. Names field paths, never values. */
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

/** The request key was already used on this order for a different command, or with another note. */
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

/** Bad input to `addOrderNote`. Names field paths, never values. */
export class NoteInputError extends Error {
  readonly code = "NOTE_INPUT_INVALID";
  constructor(readonly fields: readonly string[]) {
    super(`Order note refused: ${fields.join(", ")}`);
    this.name = "NoteInputError";
  }
}

/** A type that only a hold or a cancel writes, asked for by hand. */
export class NoteTypeNotAllowedError extends Error {
  readonly code = "NOTE_TYPE_NOT_ALLOWED";
  constructor() {
    super("This type of note can't be written by hand");
    this.name = "NoteTypeNotAllowedError";
  }
}

/** The request key was already used on this order for a different note. Nothing was written. */
export class NoteRequestKeyConflictError extends Error {
  readonly code = "NOTE_REQUEST_KEY_CONFLICT";
  constructor() {
    super("This request key was used for another note");
    this.name = "NoteRequestKeyConflictError";
  }
}

export type OrderEditRefusal =
  | "ORDER_NOT_EDITABLE"
  | "ORDER_IN_PROCESS"
  | "ORDER_HAS_ACTIVE_LABEL"
  | "ITEMS_CHANGE_IN_STORE"
  | "ADDRESS_INCOMPLETE"
  | "LINE_NOT_FOUND"
  | "LINE_MATCH_NOT_ALLOWED"
  | "LINE_ALREADY_MATCHED"
  | "SKU_NOT_FOUND"
  | "SKU_NOT_ACTIVE"
  | "SKU_ON_ORDER";

/** An order could not be edited this way (specs 0019 and 0028). Nothing was written. */
export class OrderEditRefusedError extends Error {
  constructor(
    readonly code: OrderEditRefusal,
    /** What the new address still lacks: codes, never values. Of `ADDRESS_INCOMPLETE` only. */
    readonly problems: readonly AddressProblem[] = [],
  ) {
    super(`Order edit refused: ${code}`);
    this.name = "OrderEditRefusedError";
  }
}
