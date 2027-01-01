import { ChannelRefusedError, type ChannelRefusal } from "@pns/db";
import { ApiError } from "../common/errors";

const ANSWERS: Record<ChannelRefusal, [status: number, code: string, message: string]> = {
  CLIENT_NOT_FOUND: [404, "NOT_FOUND", "Client not found"],
  STORE_NOT_FOUND: [404, "NOT_FOUND", "Store not found"],
  MAPPING_NOT_FOUND: [404, "NOT_FOUND", "Store product not found"],
  SKU_NOT_FOUND: [404, "NOT_FOUND", "Product not found"],
  CLIENT_ARCHIVED: [409, "CLIENT_ARCHIVED", "This client is archived"],
  MANUAL_STORE_FIXED: [
    409,
    "MANUAL_STORE_FIXED",
    "This store is always active. It has no connection",
  ],
  STORE_NOT_DISCONNECTED: [
    409,
    "STORE_NOT_DISCONNECTED",
    "Only a store that is not connected can be connected",
  ],
  STORE_NOT_CONNECTED: [409, "STORE_NOT_CONNECTED", "This store is not connected"],
  SYNC_RUNNING: [409, "SYNC_RUNNING", "This store is being read now. Try again when it is done"],
  SKU_NOT_ACTIVE: [409, "SKU_NOT_ACTIVE", "This product is archived"],
  FROM_TOO_OLD: [422, "FROM_TOO_OLD", "Pick a day in the last 59 days"],
  FROM_IN_FUTURE: [422, "FROM_IN_FUTURE", "Pick today or an earlier day"],
  RESOLVES_ITSELF: [409, "RESOLVES_ITSELF", "This ends by itself once the store works again"],
};

/** Runs a command and answers its refusal with our error shape. */
export async function answering<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ChannelRefusedError) throw new ApiError(...ANSWERS[error.code]);
    throw error;
  }
}
