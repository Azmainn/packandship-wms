import { Inject, Injectable, Logger } from "@nestjs/common";
import { emitEvent, recordAudit, schema as s, type Database } from "@pns/db";
import type { ClientCreateInput } from "@pns/domain";
import {
  CLIENT_STORES_MAX,
  clientDetailSchema,
  clientListSchema,
  type ClientDetail,
  type ClientList,
} from "@pns/shared";
import { and, asc, desc, eq, isNull, ne } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { afterCursor, encodeCursor, exactTime } from "../common/cursor";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";

/** The store every client gets on create (spec 0002, spec 0009 AC-1). */
const MANUAL_STORE = { channel: "manual", name: "Manual and CSV", status: "active" } as const;

const notFound = () => new ApiError(404, "NOT_FOUND", "Client not found");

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
  status: (typeof s.CLIENT_STATUSES)[number];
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
 * Clients (spec 0009): create and read. Every query runs in the caller's scope, so
 * row level security decides which clients exist for them; org and client ids come
 * from the session only.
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
        .select({ id: s.warehouses.id, code: s.warehouses.code, name: s.warehouses.name })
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
        .returning({
          id: s.clients.id,
          code: s.clients.code,
          name: s.clients.name,
          status: s.clients.status,
          createdAt: s.clients.createdAt,
        });
      if (!client) {
        throw new ApiError(409, "CLIENT_CODE_TAKEN", "This code is already used", {
          field: "code",
        });
      }
      const [store] = await tx
        .insert(s.stores)
        .values({ orgId, clientId: client.id, ...MANUAL_STORE })
        .returning({
          id: s.stores.id,
          channel: s.stores.channel,
          name: s.stores.name,
          status: s.stores.status,
        });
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
      return clientDetailSchema.parse({
        ...toSummary({ ...client, warehouse }),
        stores: [store!],
        storesTruncated: false,
      });
    });
    this.#log.log({ event: "client.created", orgId, clientId: detail.id });
    return detail;
  }

  /** `GET /clients` (AC-5): newest first, archived left out, keyset paged. */
  async list(actor: RequestAuth, cursor: string | undefined, limit: number): Promise<ClientList> {
    const rows = await this.db.withScope(actor.scope, (tx) =>
      tx
        .select({ ...summaryColumns, at: exactTime(s.clients.createdAt) })
        .from(s.clients)
        .innerJoin(s.warehouses, eq(s.warehouses.id, s.clients.warehouseId))
        .where(
          and(
            isNull(s.clients.archivedAt),
            ne(s.clients.status, "archived"),
            afterCursor(s.clients.createdAt, s.clients.id, cursor),
          ),
        )
        .orderBy(desc(s.clients.createdAt), desc(s.clients.id))
        .limit(limit + 1),
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return clientListSchema.parse({
      items: page.map(toSummary),
      nextCursor: rows.length > limit && last ? encodeCursor(last.at, last.id) : null,
    });
  }

  /**
   * `GET /clients/:id` (AC-6). Out of scope, another org's and missing all look the
   * same: 404, and no audit row.
   */
  async get(actor: RequestAuth, id: string): Promise<ClientDetail> {
    const detail = await this.db.withScope(actor.scope, async (tx) => {
      const [client] = await tx
        .select(summaryColumns)
        .from(s.clients)
        .innerJoin(s.warehouses, eq(s.warehouses.id, s.clients.warehouseId))
        .where(eq(s.clients.id, id));
      if (!client) throw notFound();
      const stores = await tx
        .select({
          id: s.stores.id,
          channel: s.stores.channel,
          name: s.stores.name,
          status: s.stores.status,
        })
        .from(s.stores)
        .where(eq(s.stores.clientId, id))
        .orderBy(asc(s.stores.createdAt), asc(s.stores.id))
        .limit(CLIENT_STORES_MAX + 1);
      return {
        ...toSummary(client),
        stores: stores.slice(0, CLIENT_STORES_MAX),
        storesTruncated: stores.length > CLIENT_STORES_MAX,
      };
    });
    return clientDetailSchema.parse(detail);
  }
}
