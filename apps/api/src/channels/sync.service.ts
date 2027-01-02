import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  ChannelRefusedError,
  type Database,
  readRuns,
  schema as s,
  startSyncRun,
  type Tx,
} from "@pns/db";
import {
  type StoreSyncInput,
  type StoreSyncResult,
  storeSyncResultSchema,
  type StoreSyncStatus,
  storeSyncStatusSchema,
} from "@pns/shared";
import { and, asc, eq, isNotNull, ne, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { DATABASE } from "../infra.module";
import { answering } from "./channel-errors";

/** A store asked this short a time ago is left out, whoever asked. */
const RECENTLY = "1 minute";

type Connected = Awaited<ReturnType<typeof connectedStores>>[number];
type Result = StoreSyncResult["stores"][number]["result"];

/** Asks the stores what changed, on a person's word (spec 0026 AC-13). The job does the reading. */
@Injectable()
export class SyncService {
  readonly #log = new Logger("Channels");

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** `GET /stores/sync`: what "Last synced" shows. A client out of scope has no stores. */
  status(actor: RequestAuth, { clientId }: StoreSyncInput): Promise<StoreSyncStatus> {
    return this.db.withScope(actor.scope, async (tx) => {
      const stores = await connectedStores(tx, { clientId });
      const times = stores.flatMap(({ lastSyncedAt }) => lastSyncedAt?.getTime() ?? []);
      return storeSyncStatusSchema.parse({
        connectedStores: stores.length,
        neverSynced: stores.length - times.length,
        lastSyncedAt: times.length > 0 ? new Date(Math.min(...times)).toISOString() : null,
      });
    });
  }

  /** `POST /stores/sync`: one answer per connected store; one that is refused stops no other. */
  async start(actor: RequestAuth, input: StoreSyncInput): Promise<StoreSyncResult> {
    const stores = await answering(
      this.db.withScope(actor.scope, async (tx) => {
        await requireAsked(tx, input);
        return connectedStores(tx, input);
      }),
    );
    const answers = [];
    for (const store of stores) {
      const result = await this.#startOne(actor, store);
      if (result) {
        const { storeId, clientId, name } = store;
        answers.push({ storeId, clientId, name, result });
      }
    }
    return storeSyncResultSchema.parse({ stores: answers });
  }

  /** Undefined for a store that was paused or disconnected since we listed it. */
  async #startOne(
    actor: RequestAuth,
    { storeId, clientId, recent }: Connected,
  ): Promise<Result | undefined> {
    const ref = { orgId: actor.scope.orgId, clientId, storeId };
    try {
      return await this.db.withScope(actor.scope, async (tx) => {
        const [newest] = await readRuns(tx, storeId, { limit: 1 });
        if (newest?.status === "running") return "busy";
        if (recent) return "recently_synced";
        const run = await startSyncRun(tx, ref, { kind: "manual", startedBy: actor.userId });
        this.#log.log({ event: "store.sync_requested", ...ref, runId: run.id });
        return "started";
      });
    } catch (error) {
      if (!(error instanceof ChannelRefusedError)) throw error;
      // Someone else's run began in between.
      if (error.code === "SYNC_RUNNING") return "busy";
      if (error.code === "STORE_NOT_CONNECTED") return undefined;
      throw error;
    }
  }
}

/** The client or store that was named has to be in the person's scope. */
async function requireAsked(tx: Tx, { clientId, storeId }: StoreSyncInput): Promise<void> {
  const named = clientId === undefined ? undefined : eq(s.stores.clientId, clientId);
  if (clientId !== undefined && (await tx.$count(s.clients, eq(s.clients.id, clientId))) === 0) {
    throw new ChannelRefusedError("CLIENT_NOT_FOUND");
  }
  if (storeId === undefined) return;
  if ((await tx.$count(s.stores, and(eq(s.stores.id, storeId), named))) === 0) {
    throw new ChannelRefusedError("STORE_NOT_FOUND");
  }
}

/**
 * The stores a sync can ask, as the poll picks them: active, with a token, of a client that is not
 * archived. Row level security keeps them in scope.
 */
const connectedStores = (tx: Tx, { clientId, storeId }: StoreSyncInput) =>
  tx
    .select({
      storeId: s.stores.id,
      clientId: s.stores.clientId,
      name: s.stores.name,
      lastSyncedAt: s.stores.lastSyncedAt,
      recent: sql<boolean>`coalesce(
        ${s.storeConnections.lastPollAt} > now() - ${RECENTLY}::interval, false)`,
    })
    .from(s.stores)
    .innerJoin(s.storeConnections, eq(s.storeConnections.storeId, s.stores.id))
    .innerJoin(s.clients, eq(s.clients.id, s.stores.clientId))
    .where(
      and(
        eq(s.stores.status, "active"),
        ne(s.clients.status, "archived"),
        isNotNull(s.storeConnections.accessTokenEnc),
        clientId === undefined ? undefined : eq(s.stores.clientId, clientId),
        storeId === undefined ? undefined : eq(s.stores.id, storeId),
      ),
    )
    .orderBy(asc(s.stores.name), asc(s.stores.id));
