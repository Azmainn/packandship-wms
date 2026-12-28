import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  acceptReturn,
  ChannelRefusedError,
  connectStore,
  type Database,
  type DataProtection,
  disconnectStore,
  readStoreConnection,
  recordConnectFailure,
  type ReturnRefusal,
  ReturnRefusedError,
  saveStoreKeys,
  schema as s,
  startProductsRun,
} from "@pns/db";
import { type ChannelConnector, ConnectorError, missingScopes } from "@pns/integrations-shopify";
import {
  clientStoreSchema,
  storeConnectionSchema,
  type StoreConnection,
  type StoreKeysInput,
} from "@pns/shared";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import type { RequestAuth } from "../auth/request-auth";
import type { ApiEnv } from "../config/env";
import { CHANNEL_CONNECTOR, DATA_PROTECTION, DATABASE } from "../infra.module";
import { answering } from "./channel-errors";

/** Where the store's approval page returns to. Each app has it in its settings, to the letter. */
const CALLBACK_PATH = "/api/v1/channels/shopify/callback";

/** Kept on the connection when an approved store could not be connected. */
const SCOPES_MISSING = "SCOPES_MISSING";

/**
 * A store's connection (spec 0022 AC-8 to AC-11). The keys go in and never come out; logs carry
 * ids and codes, never a key, a token, a state or the shop.
 */
@Injectable()
export class ConnectionService {
  readonly #log = new Logger("Channels");
  readonly #webOrigin: string;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(DATA_PROTECTION) private readonly protection: DataProtection,
    @Inject(CHANNEL_CONNECTOR) private readonly connector: ChannelConnector,
    @Inject(ConfigService) config: ConfigService<ApiEnv, true>,
  ) {
    this.#webOrigin = new URL(config.get<string>("WEB_ORIGIN")).origin;
  }

  /** `PUT .../connection` (AC-8): keeps the keys, and answers with the approval page. */
  async saveKeys(
    actor: RequestAuth,
    clientId: string,
    storeId: string,
    input: StoreKeysInput,
  ): Promise<{ authorizeUrl: string }> {
    const ref = { orgId: actor.scope.orgId, clientId, storeId };
    const { shopDomain, state } = await answering(
      this.db.withScope(actor.scope, (tx) =>
        saveStoreKeys(tx, this.protection, ref, {
          userId: actor.userId,
          appClientId: input.appClientId,
          appSecret: input.appClientSecret,
        }),
      ),
    );
    this.#log.log({ event: "store.keys_saved", ...ref });
    return {
      authorizeUrl: this.connector.authorizeUrl({
        shopDomain,
        appClientId: input.appClientId,
        redirectUri: `${this.#webOrigin}${CALLBACK_PATH}`,
        state,
      }),
    };
  }

  /** `GET .../connection`. */
  async read(actor: RequestAuth, clientId: string, storeId: string): Promise<StoreConnection> {
    const ref = { orgId: actor.scope.orgId, clientId, storeId };
    const row = await answering(
      this.db.withScope(actor.scope, (tx) => readStoreConnection(tx, ref)),
    );
    const granted = row.grantedScopes ?? [];
    return storeConnectionSchema.parse({
      ...row,
      connectedAt: row.connectedAt?.toISOString() ?? null,
      grantedScopes: granted,
      missingScopes:
        row.lastErrorCode === SCOPES_MISSING
          ? missingScopes(granted, this.connector.requiredScopes)
          : [],
    });
  }

  /** `DELETE .../connection` (AC-11): answers with the store. Its orders stay. */
  async disconnect(
    actor: RequestAuth,
    clientId: string,
    storeId: string,
  ): Promise<z.infer<typeof clientStoreSchema>> {
    const ref = { orgId: actor.scope.orgId, clientId, storeId };
    const store = await answering(
      this.db.withScope(actor.scope, async (tx) => {
        await disconnectStore(tx, ref);
        const [row] = await tx
          .select()
          .from(s.stores)
          .where(and(eq(s.stores.id, storeId), eq(s.stores.clientId, clientId)));
        return row!;
      }),
    );
    this.#log.log({ event: "store.disconnected", ...ref });
    return clientStoreSchema.parse({
      ...store,
      lastSyncedAt: store.lastSyncedAt?.toISOString() ?? null,
    });
  }

  /**
   * The client's stores, or all of them, with why a return was refused (AC-9): a person's own
   * browser comes back from Shopify, so an answer in JSON would leave them nowhere.
   */
  refusedPage(reason: ReturnRefusal | "QUERY_INVALID", clientId?: string): string {
    this.#log.warn({ event: "store.connect_refused", reason });
    const query = new URLSearchParams({ ...(clientId && { client: clientId }), connect: reason });
    return `${this.#webOrigin}/stores?${query.toString()}`;
  }

  /**
   * The return from the approval page (AC-9). The state is used up in its own transaction before
   * the code is exchanged, so a repeat of the link finds nothing, whatever the exchange answers.
   * Answers with the page to show: the client's stores, also when the approval gave too little
   * access or the exchange failed, because the store itself then says why.
   */
  async finish(actor: RequestAuth, query: Record<string, string>): Promise<string> {
    const { code, hmac, shop, state, timestamp } = query;
    if (!code || !hmac || !shop || !state || !timestamp) return this.refusedPage("QUERY_INVALID");
    const { userId, scope } = actor;
    try {
      const accepted = await this.db.withScope(scope, (tx) =>
        acceptReturn(tx, this.protection, {
          userId,
          state,
          shopDomain: shop,
          isSigned: (appSecret) => this.connector.isSignedReturn(query, appSecret),
        }),
      );
      const { ref } = accepted;
      const page = `${this.#webOrigin}/stores?client=${ref.clientId}`;
      const failed = async (errorCode: string, grantedScopes: string[]) => {
        await this.db.withScope(scope, (tx) =>
          recordConnectFailure(tx, accepted, { errorCode, grantedScopes }),
        );
        this.#log.warn({ event: "store.connect_failed", ...ref, code: errorCode });
        return page;
      };

      let tokens;
      try {
        tokens = await this.connector.exchangeCode({ ...accepted, code });
      } catch (error) {
        if (!(error instanceof ConnectorError)) throw error;
        return await failed(error.code === "REFUSED" ? "CODE_REFUSED" : error.code, []);
      }
      const { scopes } = tokens;
      if (missingScopes(scopes, this.connector.requiredScopes).length > 0) {
        return await failed(SCOPES_MISSING, scopes);
      }
      await this.db.withScope(scope, async (tx) => {
        await connectStore(tx, this.protection, accepted, {
          userId,
          tokens,
          apiVersion: this.connector.apiVersion,
        });
        // The store is connected all the same: its products can be read again at any time.
        await tx
          .transaction((sp) => startProductsRun(sp, ref, userId))
          .catch((error: unknown) => {
            if (!(error instanceof ChannelRefusedError)) throw error;
          });
      });
      this.#log.log({ event: "store.connected", ...ref });
      return page;
    } catch (error) {
      if (!(error instanceof ReturnRefusedError)) throw error;
      return this.refusedPage(error.reason, error.clientId);
    }
  }
}
