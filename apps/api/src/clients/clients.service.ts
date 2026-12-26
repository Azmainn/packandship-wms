import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  countClientStockOnHand,
  type Database,
  emitEvent,
  recordAudit,
  schema as s,
  type Tx,
} from "@pns/db";
import {
  type ClientCommand,
  type ClientCreateInput,
  type ClientEditInput,
  type ClientStatus,
  nextClientStatus,
  OPEN_ORDER_STATUSES,
  sameReturnAddress,
} from "@pns/domain";
import {
  CLIENT_STORES_MAX,
  clientDetailSchema,
  clientListSchema,
  type ClientDetail,
  type ClientList,
  type ClientSummary,
} from "@pns/shared";
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { afterCursor, exactTime, toPage } from "../common/cursor";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";

/** The store every client gets on create (spec 0002, spec 0009 AC-1). */
const MANUAL_STORE = { channel: "manual", name: "Manual and CSV", status: "active" } as const;

export const clientNotFound = () => new ApiError(404, "NOT_FOUND", "Client not found");

export const clientArchived = () => new ApiError(409, "CLIENT_ARCHIVED", "This client is archived");

/** Refused while orders are open: the count is in the message, for the person who reads it. */
const hasOpenOrders = (count: number, then: string) =>
  new ApiError(
    409,
    "CLIENT_HAS_OPEN_ORDERS",
    `This client has ${count} open ${count === 1 ? "order" : "orders"}. ${then}`,
    { count },
  );

/** Refused while the client has stock on hand (spec 0017 AC-19). Counts products, not units. */
async function refuseStockOnHand(tx: Tx, clientId: string): Promise<void> {
  const count = await countClientStockOnHand(tx, clientId);
  if (count === 0) return;
  throw new ApiError(
    409,
    "CLIENT_HAS_STOCK",
    "This client still has stock on hand. Send it back and remove it first.",
    { count },
  );
}

/** The columns of a `ClientSummary`, joined to the client's warehouse. */
const summaryColumns = {
  id: s.clients.id,
  code: s.clients.code,
  name: s.clients.name,
  status: s.clients.status,
  createdAt: s.clients.createdAt,
  warehouse: { id: s.warehouses.id, code: s.warehouses.code, name: s.warehouses.name },
};

type SummaryRow = {
  id: string;
  code: string;
  name: string;
  status: ClientSummary["status"];
  createdAt: Date;
  warehouse: { id: string; code: string; name: string };
};

const toSummary = (r: SummaryRow) => ({
  id: r.id,
  code: r.code,
  name: r.name,
  status: r.status,
  warehouse: r.warehouse,
  createdAt: r.createdAt.toISOString(),
});

/**
 * The client row under `FOR UPDATE`, which every client edit and command takes (spec 0015,
 * Locks). An order insert holds `FOR KEY SHARE` on its client, and only this lock excludes
 * it: so an import in flight is counted, and a later one reads what we commit.
 *
 * Stock posts rely on this lock too (spec 0017 AC-18 and AC-19): a movement holds the same
 * `FOR KEY SHARE`. A plain update of the status or of `shippingOnly` would not wait for a
 * post in flight, so every change of either takes this lock first.
 */
async function lockClient(tx: Tx, id: string) {
  const [row] = await tx
    .select({
      name: s.clients.name,
      status: s.clients.status,
      shippingOnly: s.clients.shippingOnly,
      returnAddress: s.clients.returnAddress,
    })
    .from(s.clients)
    .where(eq(s.clients.id, id))
    .for("update");
  if (!row) throw clientNotFound();
  return row;
}

/** The client's unfinished orders. Only counted here, never written (spec 0015 AC-6). */
const countOpenOrders = (tx: Tx, clientId: string): Promise<number> =>
  tx.$count(
    s.orders,
    and(eq(s.orders.clientId, clientId), inArray(s.orders.status, [...OPEN_ORDER_STATUSES])),
  );

/** Invited and active people who hold a scope row for this client. */
async function countUsers(tx: Tx, clientId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(distinct ${s.userScopes.userId})::int` })
    .from(s.userScopes)
    .innerJoin(s.users, eq(s.users.id, s.userScopes.userId))
    .where(
      and(eq(s.userScopes.clientId, clientId), inArray(s.users.status, ["invited", "active"])),
    );
  return row!.n;
}

/** People whose invite names this client and can still be accepted. */
async function countInvited(tx: Tx, clientId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(distinct ${s.invites.userId})::int` })
    .from(s.invites)
    .where(
      and(
        sql`${clientId}::uuid = any(${s.invites.clientIds})`,
        isNull(s.invites.acceptedAt),
        isNull(s.invites.revokedAt),
        gt(s.invites.expiresAt, sql`now()`),
      ),
    );
  return row!.n;
}

/** One client in the caller's scope, or the same 404 for hidden and missing. */
export async function readDetail(tx: Tx, actor: RequestAuth, id: string): Promise<ClientDetail> {
  const [client] = await tx
    .select({
      ...summaryColumns,
      shippingOnly: s.clients.shippingOnly,
      returnAddress: s.clients.returnAddress,
      updatedAt: s.clients.updatedAt,
    })
    .from(s.clients)
    .innerJoin(s.warehouses, eq(s.warehouses.id, s.clients.warehouseId))
    .where(eq(s.clients.id, id));
  if (!client) throw clientNotFound();
  const stores = await tx
    .select({
      id: s.stores.id,
      channel: s.stores.channel,
      name: s.stores.name,
      status: s.stores.status,
      shopDomain: s.stores.shopDomain,
      lastSyncedAt: s.stores.lastSyncedAt,
    })
    .from(s.stores)
    .where(eq(s.stores.clientId, id))
    .orderBy(asc(s.stores.createdAt), asc(s.stores.id))
    .limit(CLIENT_STORES_MAX + 1);
  return clientDetailSchema.parse({
    ...toSummary(client),
    shippingOnly: client.shippingOnly,
    returnAddress: client.returnAddress,
    updatedAt: client.updatedAt.toISOString(),
    // Under a narrower scope the counts would differ by who asks, so they are not given.
    userCount: actor.scope.clientIds === "all" ? await countUsers(tx, id) : null,
    invitedCount: actor.scope.clientIds === "all" ? await countInvited(tx, id) : null,
    stores: stores.slice(0, CLIENT_STORES_MAX).map((store) => ({
      ...store,
      lastSyncedAt: store.lastSyncedAt?.toISOString() ?? null,
    })),
    storesTruncated: stores.length > CLIENT_STORES_MAX,
  });
}

/** Clients whose name contains `q` or whose code starts with it, in any letter case. */
function matches(q: string): SQL | undefined {
  const plain = q.replace(/[\\%_]/g, "\\$&");
  return or(
    sql`${s.clients.name} ilike ${`%${plain}%`}`,
    sql`${s.clients.code}::text ilike ${`${plain}%`}`,
  );
}

/**
 * Clients: create and read (spec 0009), edit and the five status commands (spec 0015).
 * Every query runs in the caller's scope, so row level security decides which clients
 * exist for them; the org comes from the session, a client id from the path. Logs carry
 * ids and statuses, never a name or an address.
 */
@Injectable()
export class ClientsService {
  readonly #log = new Logger("Clients");

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /**
   * `POST /clients` (AC-1 to AC-4): the client, its manual store, the audit row and
   * the event in one transaction. Any refusal throws inside it, so nothing is kept.
   */
  async create(actor: RequestAuth, input: ClientCreateInput): Promise<ClientDetail> {
    const orgId = actor.scope.orgId;
    const detail = await this.db.withScope(actor.scope, async (tx) => {
      // RLS limits warehouses to the caller's org. Archived means either mark. The
      // share lock holds off an archive until this client is committed on it.
      const [warehouse] = await tx
        .select({ id: s.warehouses.id })
        .from(s.warehouses)
        .where(
          and(
            eq(s.warehouses.isDefault, true),
            isNull(s.warehouses.archivedAt),
            ne(s.warehouses.status, "archived"),
          ),
        )
        .limit(1)
        .for("share");
      if (!warehouse) {
        throw new ApiError(
          409,
          "DEFAULT_WAREHOUSE_MISSING",
          "Set a default warehouse before creating a client",
        );
      }
      // The unique (org_id, code) is blind to letter case (citext), and a second
      // request waits on it until the first commits: no row back means taken.
      const [client] = await tx
        .insert(s.clients)
        .values({
          orgId,
          warehouseId: warehouse.id,
          code: input.code,
          name: input.name,
          status: "onboarding",
          shippingOnly: false,
          returnAddress: null,
        })
        .onConflictDoNothing({ target: [s.clients.orgId, s.clients.code] })
        .returning({ id: s.clients.id });
      if (!client) {
        throw new ApiError(409, "CLIENT_CODE_TAKEN", "This code is already used", {
          field: "code",
        });
      }
      await tx.insert(s.stores).values({ orgId, clientId: client.id, ...MANUAL_STORE });
      await recordAudit(tx, {
        action: "client.created",
        orgId,
        clientId: client.id,
        targetId: client.id,
      });
      await emitEvent(tx, {
        type: "client.created",
        orgId,
        clientId: client.id,
        payload: { clientId: client.id },
      });
      // Parsed inside the transaction: a shape mismatch rolls the create back
      // rather than answering 500 for a client that now exists.
      return readDetail(tx, actor, client.id);
    });
    this.#log.log({ event: "client.created", orgId, clientId: detail.id });
    return detail;
  }

  /**
   * `GET /clients` (AC-5): newest first, keyset paged. Archived ones are left out unless
   * the caller asks for them by status (spec 0015 AC-13).
   */
  async list(
    actor: RequestAuth,
    query: {
      cursor?: string | undefined;
      limit: number;
      status?: ClientStatus | undefined;
      q?: string | undefined;
    },
  ): Promise<ClientList> {
    const rows = await this.db.withScope(actor.scope, (tx) =>
      tx
        .select({ ...summaryColumns, at: exactTime(s.clients.createdAt) })
        .from(s.clients)
        .innerJoin(s.warehouses, eq(s.warehouses.id, s.clients.warehouseId))
        .where(
          and(
            query.status
              ? eq(s.clients.status, query.status)
              : and(isNull(s.clients.archivedAt), ne(s.clients.status, "archived")),
            query.q ? matches(query.q) : undefined,
            afterCursor(s.clients.createdAt, s.clients.id, query.cursor),
          ),
        )
        .orderBy(desc(s.clients.createdAt), desc(s.clients.id))
        .limit(query.limit + 1),
    );
    const { page, nextCursor } = toPage(rows, query.limit);
    return clientListSchema.parse({ items: page.map(toSummary), nextCursor });
  }

  /**
   * `GET /clients/:id` (AC-6). Out of scope, another org's and missing all look the
   * same: 404, and no audit row.
   */
  get(actor: RequestAuth, id: string): Promise<ClientDetail> {
    return this.db.withScope(actor.scope, (tx) => readDetail(tx, actor, id));
  }

  /**
   * `PATCH /clients/:id` (spec 0015 AC-1 to AC-3): saves only what differs from the stored
   * row. An edit that changes nothing writes nothing. A new address is refused when the
   * stored one is no longer the one the person started from.
   */
  async edit(actor: RequestAuth, id: string, input: ClientEditInput): Promise<ClientDetail> {
    const orgId = actor.scope.orgId;
    const { detail, changed } = await this.db.withScope(actor.scope, async (tx) => {
      const row = await lockClient(tx, id);
      if (row.status === "archived") {
        throw clientArchived();
      }
      const set: Partial<typeof s.clients.$inferInsert> = {};
      const changed: string[] = [];
      if (input.name !== undefined && input.name !== row.name) {
        set.name = input.name;
        changed.push("name");
      }
      if (
        input.returnAddress !== undefined &&
        !sameReturnAddress(input.returnAddress, row.returnAddress)
      ) {
        if (!sameReturnAddress(input.previousReturnAddress ?? null, row.returnAddress)) {
          throw new ApiError(
            409,
            "CLIENT_ADDRESS_CHANGED",
            "The return address was changed after you opened it",
            { returnAddress: row.returnAddress },
          );
        }
        set.returnAddress = input.returnAddress;
        changed.push("return_address");
      }
      if (input.shippingOnly !== undefined && input.shippingOnly !== row.shippingOnly) {
        // Open orders were decided under the old mode, with or without reserved stock.
        const open = await countOpenOrders(tx, id);
        if (open > 0) {
          throw hasOpenOrders(open, "Shipping only can change once none is open.");
        }
        // Only on the way to shipping only: nothing would track that stock any more.
        if (input.shippingOnly) await refuseStockOnHand(tx, id);
        set.shippingOnly = input.shippingOnly;
        changed.push("shipping_only");
      }
      if (changed.length > 0) {
        await tx.update(s.clients).set(set).where(eq(s.clients.id, id));
        await recordAudit(tx, {
          action: "client.updated",
          orgId,
          clientId: id,
          targetId: id,
          changedFields: changed,
          details: set.shippingOnly === undefined ? {} : { shippingOnly: set.shippingOnly },
        });
      }
      return { detail: await readDetail(tx, actor, id), changed };
    });
    if (changed.length > 0) {
      this.#log.log({ event: "client.updated", orgId, clientId: id, fields: changed });
    }
    return detail;
  }

  /**
   * The five status commands (spec 0015 AC-4 to AC-6): the status, its audit row and its
   * event, or none. Other modules read the status or the event; no order is touched here.
   */
  async command(actor: RequestAuth, id: string, command: ClientCommand): Promise<ClientDetail> {
    const orgId = actor.scope.orgId;
    const { detail, from, to } = await this.db.withScope(actor.scope, async (tx) => {
      const { status: from } = await lockClient(tx, id);
      const to = nextClientStatus(command, from);
      if (!to) {
        throw new ApiError(
          409,
          "CLIENT_STATUS_CONFLICT",
          `This client is now ${from}, so this can't be done`,
          { status: from },
        );
      }
      if (to === "archived") {
        const open = await countOpenOrders(tx, id);
        if (open > 0) throw hasOpenOrders(open, "Finish or cancel every open order first.");
        await refuseStockOnHand(tx, id);
      }
      await tx
        .update(s.clients)
        .set({ status: to, archivedAt: to === "archived" ? sql`now()` : null })
        .where(eq(s.clients.id, id));
      await recordAudit(tx, {
        action: "client.status_changed",
        orgId,
        clientId: id,
        targetId: id,
        details: { from, to },
      });
      await emitEvent(tx, {
        type: "client.status_changed",
        orgId,
        clientId: id,
        payload: { clientId: id, from, to },
      });
      return { detail: await readDetail(tx, actor, id), from, to };
    });
    this.#log.log({ event: "client.status_changed", orgId, clientId: id, from, to });
    return detail;
  }
}
