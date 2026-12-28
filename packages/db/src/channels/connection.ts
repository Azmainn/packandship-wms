import { createHash, randomBytes } from "node:crypto";
import type { StoreStatus } from "@pns/domain";
import { and, eq, isNull, sql } from "drizzle-orm";
import { emitEvent, recordAudit } from "../audit";
import type { Tx } from "../database";
import type { DataProtection } from "../protection";
import { clients, exceptions, storeConnections, stores, syncRuns } from "../schema";
import { ChannelRefusedError, type ReturnRefusal, ReturnRefusedError } from "./errors";
import { reportException } from "./exceptions";

/** How long the owner's approval may take (spec 0022 AC-9). */
const STATE_MINUTES = 10;

/** One store, by the ids the caller gave. Row level security decides whether it exists. */
export interface StoreRef {
  orgId: string;
  clientId: string;
  storeId: string;
}

/** A token pair as a connector answers it. */
export interface StoreTokens {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  scopes: string[];
}

type SecretColumn = "app_secret" | "access_token" | "refresh_token";
/** Binds a ciphertext to its store and column, so it can't be read from another place. */
const context = ({ orgId, storeId }: Pick<StoreRef, "orgId" | "storeId">, column: SecretColumn) =>
  `${orgId}:store_connections:${storeId}:${column}`;

const NO_TOKENS = {
  accessTokenEnc: null,
  accessTokenExpiresAt: null,
  refreshTokenEnc: null,
  refreshTokenExpiresAt: null,
} as const;
const NO_STATE = { connectStateHash: null, connectStateExpiresAt: null } as const;

/** Of the value and the person, so a link that somebody else opens does nothing. */
const stateHash = (state: string, userId: string): string =>
  createHash("sha256")
    .update(JSON.stringify([state, userId]))
    .digest("hex");

/**
 * Locks a store and its connection in the order of every writer of `stores` (AGENTS.md): the
 * client, the store, the connection. Needs a scope over every client of the org.
 */
async function lockConnection(tx: Tx, { orgId, clientId, storeId }: StoreRef) {
  const [client] = await tx
    .select({ status: clients.status })
    .from(clients)
    .where(and(eq(clients.id, clientId), eq(clients.orgId, orgId)))
    .for("no key update");
  if (!client) throw new ChannelRefusedError("CLIENT_NOT_FOUND");
  const [store] = await tx
    .select()
    .from(stores)
    .where(and(eq(stores.id, storeId), eq(stores.clientId, clientId)))
    .for("update");
  if (!store) throw new ChannelRefusedError("STORE_NOT_FOUND");
  const [connection] = await tx
    .select()
    .from(storeConnections)
    .where(eq(storeConnections.storeId, storeId))
    .for("update");
  return { clientArchived: client.status === "archived", store, connection };
}

/** The one writer of `disconnected` to `active` and back (spec 0022): status, audit and event. */
async function setStatus(tx: Tx, ref: StoreRef, from: StoreStatus, to: StoreStatus) {
  const { orgId, clientId, storeId } = ref;
  await tx.update(stores).set({ status: to }).where(eq(stores.id, storeId));
  await recordAudit(tx, {
    action: "store.status_changed",
    orgId,
    clientId,
    targetId: storeId,
    details: { from, to },
  });
  await emitEvent(tx, {
    type: "store.status_changed",
    orgId,
    clientId,
    payload: { storeId, from, to },
  });
}

/**
 * Keeps the keys of a store's own app and makes a state for its approval page (AC-8). A second
 * save replaces the keys and the state, so only the last approval page counts.
 */
export async function saveStoreKeys(
  tx: Tx,
  dp: DataProtection,
  ref: StoreRef,
  input: { userId: string; appClientId: string; appSecret: string },
): Promise<{ shopDomain: string; state: string }> {
  const { orgId, clientId, storeId } = ref;
  const { clientArchived, store } = await lockConnection(tx, ref);
  if (clientArchived) throw new ChannelRefusedError("CLIENT_ARCHIVED");
  // The manual store is always active, so it ends here too.
  if (store.status !== "disconnected" || store.shopDomain === null) {
    throw new ChannelRefusedError("STORE_NOT_DISCONNECTED");
  }
  const state = randomBytes(32).toString("base64url");
  const values = {
    appClientId: input.appClientId,
    appSecretEnc: dp.encryptField(input.appSecret, context(ref, "app_secret")),
    ...NO_TOKENS,
    // What an earlier approval gave, or why it failed, says nothing about these keys.
    grantedScopes: [],
    lastErrorCode: null,
    lastErrorAt: null,
    connectStateHash: stateHash(state, input.userId),
    connectStateExpiresAt: sql`now() + make_interval(mins => ${STATE_MINUTES})`,
  };
  await tx
    .insert(storeConnections)
    .values({ orgId, clientId, storeId, ...values })
    .onConflictDoUpdate({ target: storeConnections.storeId, set: values });
  await recordAudit(tx, { action: "store.keys_saved", orgId, clientId, targetId: storeId });
  return { shopDomain: store.shopDomain, state };
}

/** What the exchange of the code needs, and the proof that nothing changed meanwhile. */
export interface AcceptedReturn {
  ref: StoreRef;
  shopDomain: string;
  appClientId: string;
  appSecret: string;
  appSecretEnc: string;
}

/**
 * Accepts the return from the approval page once (AC-9): made for this person and store,
 * younger than 10 minutes, signed with this store's secret, and about this store's shop. A
 * return that fails any of them changes nothing.
 */
export async function acceptReturn(
  tx: Tx,
  dp: DataProtection,
  input: {
    userId: string;
    state: string;
    shopDomain: string;
    isSigned: (appSecret: string) => boolean;
  },
): Promise<AcceptedReturn> {
  const hash = stateHash(input.state, input.userId);
  const [found] = await tx
    .select({
      orgId: storeConnections.orgId,
      clientId: storeConnections.clientId,
      storeId: storeConnections.storeId,
    })
    .from(storeConnections)
    .where(eq(storeConnections.connectStateHash, hash));
  if (!found) throw new ReturnRefusedError("STATE_INVALID");
  const refused = (reason: ReturnRefusal) => new ReturnRefusedError(reason, found.clientId);
  const { clientArchived, store, connection } = await lockConnection(tx, found);
  // Used or replaced while we waited for the lock.
  if (connection?.connectStateHash !== hash) throw refused("STATE_INVALID");
  const [clock] = await tx
    .select({ young: sql<boolean>`${storeConnections.connectStateExpiresAt} > clock_timestamp()` })
    .from(storeConnections)
    .where(eq(storeConnections.storeId, found.storeId));
  if (!clock?.young) throw refused("STATE_EXPIRED");
  const appSecret = dp.decryptField(connection.appSecretEnc, context(found, "app_secret"));
  if (!input.isSigned(appSecret)) throw refused("SIGNATURE_INVALID");
  if (store.shopDomain === null || input.shopDomain.toLowerCase() !== store.shopDomain) {
    throw refused("SHOP_MISMATCH");
  }
  if (clientArchived || store.status !== "disconnected") {
    throw refused("STORE_CHANGED");
  }
  await tx
    .update(storeConnections)
    .set(NO_STATE)
    .where(eq(storeConnections.storeId, found.storeId));
  return {
    ref: found,
    shopDomain: store.shopDomain,
    appClientId: connection.appClientId,
    appSecret,
    appSecretEnc: connection.appSecretEnc,
  };
}

/** The store as it must still be when the exchange has answered. */
async function lockAccepted(tx: Tx, accepted: AcceptedReturn): Promise<void> {
  const { clientArchived, store, connection } = await lockConnection(tx, accepted.ref);
  if (
    clientArchived ||
    store.status !== "disconnected" ||
    connection?.appSecretEnc !== accepted.appSecretEnc
  ) {
    throw new ReturnRefusedError("STORE_CHANGED", accepted.ref.clientId);
  }
}

/** Keeps the token pair and makes the store active (AC-9). */
export async function connectStore(
  tx: Tx,
  dp: DataProtection,
  accepted: AcceptedReturn,
  input: { userId: string; tokens: StoreTokens; apiVersion: string },
): Promise<void> {
  const { ref } = accepted;
  await lockAccepted(tx, accepted);
  await tx
    .update(storeConnections)
    .set({
      ...encryptTokens(dp, ref, input.tokens),
      grantedScopes: input.tokens.scopes,
      apiVersion: input.apiVersion,
      connectedAt: sql`now()`,
      connectedBy: input.userId,
      lastErrorCode: null,
      lastErrorAt: null,
    })
    .where(eq(storeConnections.storeId, ref.storeId));
  await setStatus(tx, ref, "disconnected", "active");
  // It works again, so nobody has to look at it.
  await tx
    .update(exceptions)
    .set({ resolvedAt: sql`now()` })
    .where(
      and(
        eq(exceptions.storeId, ref.storeId),
        eq(exceptions.kind, "store_disconnected"),
        isNull(exceptions.resolvedAt),
      ),
    );
}

/** Says why an approved store is not connected. Its status and tokens stay as they are: none. */
export async function recordConnectFailure(
  tx: Tx,
  accepted: AcceptedReturn,
  input: { errorCode: string; grantedScopes: string[] },
): Promise<void> {
  await lockAccepted(tx, accepted);
  await tx
    .update(storeConnections)
    .set({
      grantedScopes: input.grantedScopes,
      lastErrorCode: input.errorCode,
      lastErrorAt: sql`now()`,
    })
    .where(eq(storeConnections.storeId, accepted.ref.storeId));
}

export function encryptTokens(dp: DataProtection, ref: StoreRef, tokens: StoreTokens) {
  return {
    accessTokenEnc: dp.encryptField(tokens.accessToken, context(ref, "access_token")),
    accessTokenExpiresAt: tokens.accessTokenExpiresAt,
    refreshTokenEnc: dp.encryptField(tokens.refreshToken, context(ref, "refresh_token")),
    refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
  };
}

export const decryptSecret = (
  dp: DataProtection,
  ref: Pick<StoreRef, "orgId" | "storeId">,
  column: SecretColumn,
  stored: string,
): string => dp.decryptField(stored, context(ref, column));

/**
 * Wipes a store's tokens and makes it `disconnected` (AC-11); its orders stay. A run in progress
 * ends as failed. Safe to repeat: a store that is not connected only loses what is left. With
 * `refused`, only while the store still holds the token the channel refused (AC-10); false when
 * it does not, because another worker renewed it meanwhile.
 */
export async function disconnectStore(
  tx: Tx,
  ref: StoreRef,
  refused?: { errorCode: string; accessTokenEnc: string },
): Promise<boolean> {
  const { orgId, clientId, storeId } = ref;
  const { store, connection } = await lockConnection(tx, ref);
  if (store.channel === "manual") throw new ChannelRefusedError("MANUAL_STORE_FIXED");
  if (refused && connection?.accessTokenEnc !== refused.accessTokenEnc) return false;
  if (connection) {
    await tx
      .update(storeConnections)
      .set({
        ...NO_TOKENS,
        ...NO_STATE,
        lastErrorCode: refused?.errorCode ?? null,
        lastErrorAt: refused ? sql`now()` : null,
      })
      .where(eq(storeConnections.storeId, storeId));
  }
  await tx
    .update(syncRuns)
    .set({ status: "failed", errorCode: "STORE_DISCONNECTED", finishedAt: sql`now()` })
    .where(and(eq(syncRuns.storeId, storeId), eq(syncRuns.status, "running")));
  if (store.status === "active" || store.status === "paused") {
    await setStatus(tx, ref, store.status, "disconnected");
  } else if (connection && connection.accessTokenEnc !== null) {
    // An archived store that still held its tokens.
    await recordAudit(tx, { action: "store.tokens_wiped", orgId, clientId, targetId: storeId });
  }
  if (refused) {
    await reportException(tx, ref, {
      kind: "store_disconnected",
      sourceRef: storeId,
      errorCode: refused.errorCode,
    });
  }
  return true;
}

/** What an admin may see of a store's connection: never a secret, not even as ciphertext. */
export async function readStoreConnection(tx: Tx, { clientId, storeId }: StoreRef) {
  const [row] = await tx
    .select({
      hasTokens: sql<boolean>`${storeConnections.accessTokenEnc} is not null`,
      status: stores.status,
      connectedAt: storeConnections.connectedAt,
      grantedScopes: storeConnections.grantedScopes,
      appClientId: storeConnections.appClientId,
      lastErrorCode: storeConnections.lastErrorCode,
    })
    .from(stores)
    .leftJoin(storeConnections, eq(storeConnections.storeId, stores.id))
    .where(and(eq(stores.id, storeId), eq(stores.clientId, clientId)));
  if (!row) throw new ChannelRefusedError("STORE_NOT_FOUND");
  const { hasTokens, status, ...rest } = row;
  return { ...rest, connected: hasTokens && (status === "active" || status === "paused") };
}
