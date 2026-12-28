import { ChannelRefusedError, schema as s, type Tx } from "@pns/db";
import { and, eq } from "drizzle-orm";

/** Outside the caller's scope, or another client's: there is no such store. */
export async function requireStore(tx: Tx, clientId: string, storeId: string): Promise<void> {
  const count = await tx.$count(
    s.stores,
    and(eq(s.stores.id, storeId), eq(s.stores.clientId, clientId)),
  );
  if (count === 0) throw new ChannelRefusedError("STORE_NOT_FOUND");
}
