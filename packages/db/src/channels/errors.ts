export type ChannelRefusal =
  | "CLIENT_NOT_FOUND"
  | "CLIENT_ARCHIVED"
  | "STORE_NOT_FOUND"
  | "MANUAL_STORE_FIXED"
  | "STORE_NOT_DISCONNECTED"
  | "STORE_NOT_CONNECTED"
  | "SYNC_RUNNING"
  | "MAPPING_NOT_FOUND"
  | "SKU_NOT_FOUND"
  | "SKU_NOT_ACTIVE"
  | "FROM_TOO_OLD"
  | "FROM_IN_FUTURE"
  | "RESOLVES_ITSELF";

/** The command is well formed but may not happen now (spec 0022). Nothing of it is kept. */
export class ChannelRefusedError extends Error {
  constructor(readonly code: ChannelRefusal) {
    super(`Refused: ${code}`);
    this.name = "ChannelRefusedError";
  }
}

export type ReturnRefusal =
  "STATE_INVALID" | "STATE_EXPIRED" | "SHOP_MISMATCH" | "SIGNATURE_INVALID" | "STORE_CHANGED";

/** A return from the approval page that is not the one we wait for (spec 0022 AC-9). */
export class ReturnRefusedError extends Error {
  constructor(
    readonly reason: ReturnRefusal,
    /** The client whose store it was for, when the state named one. */
    readonly clientId?: string,
  ) {
    super(`The return was refused: ${reason}`);
    this.name = "ReturnRefusedError";
  }
}
