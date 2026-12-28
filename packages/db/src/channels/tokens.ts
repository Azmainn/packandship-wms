import { and, eq } from "drizzle-orm";
import type { Database, Tx } from "../database";
import type { DataProtection } from "../protection";
import { storeConnections, stores } from "../schema";
import {
  decryptSecret,
  disconnectStore,
  encryptTokens,
  type StoreRef,
  type StoreTokens,
} from "./connection";
import { ChannelRefusedError } from "./errors";

/** A token with less than this left is renewed first (spec 0022 AC-10). */
const ACCESS_MARGIN_MS = 5 * 60_000;

/** Thrown when the channel refused the store's token: the store is `disconnected` now. */
export class StoreTokenRefusedError extends Error {
  readonly code = "TOKEN_REFUSED";
  constructor() {
    super("The sales channel refused the store's token");
    this.name = "StoreTokenRefusedError";
  }
}

/** How a store's tokens are renewed: the connector's call, and which of its errors is a no. */
export interface TokenRenewal {
  renew(shop: {
    shopDomain: string;
    appClientId: string;
    appSecret: string;
    refreshToken: string;
  }): Promise<StoreTokens>;
  /** True for a refusal that will not change; any other error may pass. */
  isRefusal(error: unknown): boolean;
}

/** What a call to the store needs, and `refused` for when the store does not accept it. */
export interface StoreAccess {
  shopDomain: string;
  accessToken: string;
  /** Disconnects the store, unless another worker has renewed the token since. */
  refused(): Promise<StoreTokenRefusedError>;
}

async function readTokens(tx: Tx, { clientId, storeId }: StoreRef, lock: boolean) {
  const query = tx
    .select()
    .from(storeConnections)
    .where(and(eq(storeConnections.storeId, storeId), eq(storeConnections.clientId, clientId)));
  const [row] = await (lock ? query.for("update") : query);
  const [store] = await tx
    .select({ shopDomain: stores.shopDomain, status: stores.status })
    .from(stores)
    .where(and(eq(stores.id, storeId), eq(stores.clientId, clientId)));
  if (
    !row?.accessTokenEnc ||
    !row.accessTokenExpiresAt ||
    !row.refreshTokenEnc ||
    !row.refreshTokenExpiresAt ||
    !store?.shopDomain ||
    (store.status !== "active" && store.status !== "paused")
  ) {
    throw new ChannelRefusedError("STORE_NOT_CONNECTED");
  }
  return {
    shopDomain: store.shopDomain,
    appClientId: row.appClientId,
    appSecretEnc: row.appSecretEnc,
    accessTokenEnc: row.accessTokenEnc,
    accessEndsAt: row.accessTokenExpiresAt.getTime(),
    refreshTokenEnc: row.refreshTokenEnc,
    refreshEndsAt: row.refreshTokenExpiresAt.getTime(),
  };
}

/**
 * A token of the store that is good for the next call (AC-10), for a job: its scope is the
 * whole org, because a refusal locks the client. A token with less than 5 minutes left is
 * renewed under a lock on the connection row, and the new pair is saved in that transaction,
 * so of two workers one renews and the other takes its result. With `refreshEndsBefore` the
 * pair is also renewed when its refresh token ends sooner. A renewal that is refused
 * disconnects the store in a second transaction, in the order of every writer of `stores`.
 */
export async function storeAccess(
  db: Database,
  dp: DataProtection,
  ref: StoreRef,
  renewal: TokenRenewal,
  options: { refreshEndsBefore?: Date } = {},
): Promise<StoreAccess> {
  const scope = { orgId: ref.orgId, clientIds: "all" as const, userId: null };
  const refusedWith = (accessTokenEnc: string) => async () => {
    await db.withScope(scope, (tx) =>
      disconnectStore(tx, ref, { errorCode: "TOKEN_REFUSED", accessTokenEnc }),
    );
    return new StoreTokenRefusedError();
  };
  const ending = (held: { accessEndsAt: number; refreshEndsAt: number }) =>
    held.accessEndsAt - Date.now() < ACCESS_MARGIN_MS ||
    (options.refreshEndsBefore !== undefined &&
      held.refreshEndsAt < options.refreshEndsBefore.getTime());

  let held = await db.withScope(scope, (tx) => readTokens(tx, ref, false));
  if (ending(held)) {
    let refusal: string | null = null;
    held = await db.withScope(scope, async (tx) => {
      const now = await readTokens(tx, ref, true);
      if (!ending(now)) return now;
      let tokens: StoreTokens;
      try {
        tokens = await renewal.renew({
          shopDomain: now.shopDomain,
          appClientId: now.appClientId,
          appSecret: decryptSecret(dp, ref, "app_secret", now.appSecretEnc),
          refreshToken: decryptSecret(dp, ref, "refresh_token", now.refreshTokenEnc),
        });
      } catch (error) {
        if (!renewal.isRefusal(error)) throw error;
        refusal = now.accessTokenEnc;
        return now;
      }
      const encrypted = encryptTokens(dp, ref, tokens);
      await tx
        .update(storeConnections)
        .set({ ...encrypted, grantedScopes: tokens.scopes })
        .where(eq(storeConnections.storeId, ref.storeId));
      return { ...now, ...encrypted, accessEndsAt: tokens.accessTokenExpiresAt.getTime() };
    });
    if (refusal !== null) throw await refusedWith(refusal)();
  }
  return {
    shopDomain: held.shopDomain,
    accessToken: decryptSecret(dp, ref, "access_token", held.accessTokenEnc),
    refused: refusedWith(held.accessTokenEnc),
  };
}
