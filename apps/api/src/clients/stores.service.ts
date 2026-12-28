import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type Database,
  disconnectStore,
  emitEvent,
  recordAudit,
  schema as s,
  type Tx,
} from "@pns/db";
import {
  isFixedStore,
  nextStoreStatus,
  OPEN_ORDER_STATUSES,
  type StoreCommand,
  type StoreCreateInput,
  type StoreRenameInput,
  type StoreStatus,
} from "@pns/domain";
import { CLIENT_STORES_MAX, type ClientDetail } from "@pns/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";
import { clientArchived, clientNotFound, readDetail } from "./clients.service";

const conflict = (code: string, message: string, details?: Record<string, unknown>) =>
  new ApiError(409, code, message, details);

/** The status as the screens name it. */
const inWords = (status: StoreStatus): string =>
  status === "disconnected" ? "not connected" : `now ${status}`;

/**
 * Locks the client before one of its stores (spec 0015, Locks). `FOR NO KEY UPDATE` waits for
 * a client command and for another store command of this client. It lets an order import pass,
 * which locks its store first and its client second: with `FOR UPDATE` here, the two could
 * wait on each other for ever.
 */
async function lockClient(tx: Tx, id: string): Promise<{ archived: boolean }> {
  const [row] = await tx
    .select({ status: s.clients.status })
    .from(s.clients)
    .where(eq(s.clients.id, id))
    .for("no key update");
  if (!row) throw clientNotFound();
  return { archived: row.status === "archived" };
}

/**
 * One store of the client, locked. `FOR UPDATE` excludes the lock an order insert takes on its
 * store, so an import in flight is counted, and a later one reads what we commit.
 */
async function lockStore(tx: Tx, clientId: string, storeId: string) {
  const client = await lockClient(tx, clientId);
  const [store] = await tx
    .select({ channel: s.stores.channel, name: s.stores.name, status: s.stores.status })
    .from(s.stores)
    .where(and(eq(s.stores.id, storeId), eq(s.stores.clientId, clientId)))
    .for("update");
  if (!store) throw new ApiError(404, "NOT_FOUND", "Store not found");
  if (client.archived) throw clientArchived();
  return store;
}

/** Refuses while the store has an unfinished order. Only counted here, never written. */
async function refuseOpenOrders(tx: Tx, storeId: string): Promise<void> {
  const count = await tx.$count(
    s.orders,
    and(eq(s.orders.storeId, storeId), inArray(s.orders.status, [...OPEN_ORDER_STATUSES])),
  );
  if (count === 0) return;
  const orders = count === 1 ? "order" : "orders";
  throw conflict(
    "STORE_HAS_OPEN_ORDERS",
    `This store has ${count} open ${orders}. Finish or cancel every open order first.`,
    { count },
  );
}

/**
 * A client's stores (spec 0015 AC-10 and AC-11), of any sales channel. Every write answers
 * with the whole client. Connecting a store, and its credentials, belong to feature 23. Logs
 * carry ids and statuses, never a name or a shop domain.
 */
@Injectable()
export class StoresService {
  readonly #log = new Logger("Stores");

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** `POST /clients/:id/stores`: the store, its audit row and its event, or none. */
  async create(actor: RequestAuth, id: string, input: StoreCreateInput): Promise<ClientDetail> {
    const orgId = actor.scope.orgId;
    const { detail, storeId } = await this.db.withScope(actor.scope, async (tx) => {
      const client = await lockClient(tx, id);
      if (client.archived) throw clientArchived();
      // Under the client's lock, so two at once cannot both be the last one.
      const count = await tx.$count(s.stores, eq(s.stores.clientId, id));
      if (count >= CLIENT_STORES_MAX) {
        throw conflict(
          "STORE_LIMIT_REACHED",
          `A client can have ${CLIENT_STORES_MAX} stores, archived ones too`,
        );
      }
      // The domain is unique over every store there is, archived ones too. A second request
      // waits on it until the first commits: no row back means taken.
      const [store] = await tx
        .insert(s.stores)
        .values({
          orgId,
          clientId: id,
          channel: input.channel,
          name: input.name,
          shopDomain: input.shopDomain,
          status: "disconnected",
        })
        .onConflictDoNothing({
          target: s.stores.shopDomain,
          where: sql`shop_domain is not null`,
        })
        .returning({ id: s.stores.id });
      if (!store) {
        // Only this client's stores are looked at: another's is never described.
        const own = await tx.$count(
          s.stores,
          and(eq(s.stores.clientId, id), eq(s.stores.shopDomain, input.shopDomain)),
        );
        throw conflict(
          "SHOP_DOMAIN_TAKEN",
          own > 0
            ? "This shop is already on this client. Restore it from the list if it is archived."
            : "This shop is already linked to another client.",
          { field: "shopDomain", sameClient: own > 0 },
        );
      }
      const { channel } = input;
      await recordAudit(tx, {
        action: "store.created",
        orgId,
        clientId: id,
        targetId: store.id,
        details: { channel },
      });
      await emitEvent(tx, {
        type: "store.created",
        orgId,
        clientId: id,
        payload: { storeId: store.id, channel },
      });
      return { detail: await readDetail(tx, actor, id), storeId: store.id };
    });
    this.#log.log({ event: "store.created", orgId, clientId: id, storeId });
    return detail;
  }

  /** `PATCH /clients/:id/stores/:storeId`: its name, the manual store's too. */
  async rename(
    actor: RequestAuth,
    id: string,
    storeId: string,
    { name }: StoreRenameInput,
  ): Promise<ClientDetail> {
    const orgId = actor.scope.orgId;
    const { detail, changed } = await this.db.withScope(actor.scope, async (tx) => {
      const store = await lockStore(tx, id, storeId);
      if (store.status === "archived") throw conflict("STORE_ARCHIVED", "This store is archived");
      const changed = name !== store.name;
      if (changed) {
        await tx.update(s.stores).set({ name }).where(eq(s.stores.id, storeId));
        await recordAudit(tx, {
          action: "store.updated",
          orgId,
          clientId: id,
          targetId: storeId,
          changedFields: ["name"],
          details: {},
        });
      }
      return { detail: await readDetail(tx, actor, id), changed };
    });
    if (changed) this.#log.log({ event: "store.updated", orgId, clientId: id, storeId });
    return detail;
  }

  /** The four status commands: the status, its audit row and its event, or none. */
  async command(
    actor: RequestAuth,
    id: string,
    storeId: string,
    command: StoreCommand,
  ): Promise<ClientDetail> {
    const orgId = actor.scope.orgId;
    const { detail, from, to } = await this.db.withScope(actor.scope, async (tx) => {
      const { channel, status: from } = await lockStore(tx, id, storeId);
      if (isFixedStore(channel)) {
        throw conflict("MANUAL_STORE_FIXED", "This store is always active. It can only be renamed");
      }
      const to = nextStoreStatus(command, from);
      if (!to) {
        throw conflict(
          "STORE_STATUS_CONFLICT",
          `This store is ${inWords(from)}, so this can't be done`,
          { status: from },
        );
      }
      if (to === "archived") await refuseOpenOrders(tx, storeId);
      await tx
        .update(s.stores)
        .set({ status: to, archivedAt: to === "archived" ? sql`now()` : null })
        .where(eq(s.stores.id, storeId));
      // Our access to the shop ends with it (spec 0022): the tokens, and a reading in progress.
      if (to === "archived") await disconnectStore(tx, { orgId, clientId: id, storeId });
      await recordAudit(tx, {
        action: "store.status_changed",
        orgId,
        clientId: id,
        targetId: storeId,
        details: { from, to },
      });
      await emitEvent(tx, {
        type: "store.status_changed",
        orgId,
        clientId: id,
        payload: { storeId, from, to },
      });
      return { detail: await readDetail(tx, actor, id), from, to };
    });
    this.#log.log({ event: "store.status_changed", orgId, clientId: id, storeId, from, to });
    return detail;
  }
}
