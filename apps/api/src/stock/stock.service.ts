import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type Database,
  defaultStockLocation,
  InsufficientStockError,
  postStock,
  recordAudit,
  requestScanId,
  schema as s,
  StockInputError,
  type StockRefusal,
  StockRefusedError,
  StockRequestKeyConflictError,
  type Tx,
} from "@pns/db";
import type { OpeningStockInput } from "@pns/domain";
import {
  type OpeningStockResult,
  openingStockResultSchema,
  type StockItem,
  stockItemSchema,
  type StockList,
  stockListSchema,
} from "@pns/shared";
import { and, desc, eq, isNull, ne, type SQL, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { afterCursor, exactTime, toPage } from "../common/cursor";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";
import type { StockListQuery } from "./stock.controller";

const clientNotFound = () => new ApiError(404, "NOT_FOUND", "Client not found");
const productNotFound = (details?: { index: number }) =>
  new ApiError(404, "NOT_FOUND", "Product not found", details);

/**
 * The product has at least one movement, so "none on hand" is a count and not a gap. With
 * `limit 1` Postgres looks each listed product up in the index; a plain `exists` here made it
 * read the whole ledger for one page.
 */
const counted = sql<boolean>`(
  select true from ${s.stockMovements} m where m.sku_id = ${s.skus.id} limit 1
) is not null`;
const uncounted = sql`not exists (
  select 1 from ${s.stockMovements} m where m.sku_id = ${s.skus.id}
)`;

const itemColumns = {
  id: s.skus.id,
  sku: s.skus.sku,
  name: s.skus.name,
  imageUrl: s.skus.imageUrl,
  skuStatus: s.skus.status,
  skuArchivedAt: s.skus.archivedAt,
  client: { id: s.clients.id, code: s.clients.code, name: s.clients.name },
  clientStatus: s.clients.status,
  clientArchivedAt: s.clients.archivedAt,
  shippingOnly: s.clients.shippingOnly,
  onHand: sql`coalesce((
    select sum(b.on_hand) from ${s.stockBalances} b where b.sku_id = ${s.skus.id}
  ), 0)`.mapWith(Number),
  counted,
};

const items = (tx: Tx) =>
  tx
    .select(itemColumns)
    .from(s.skus)
    .innerJoin(s.clients, eq(s.clients.id, s.skus.clientId))
    .$dynamic();

const toItem = (r: Awaited<ReturnType<typeof items>>[number]): StockItem => ({
  sku: { id: r.id, sku: r.sku, name: r.name, imageUrl: r.imageUrl },
  client: r.client,
  onHand: r.onHand,
  counted: r.counted,
  // The same rule as a post's refusal. Archived means either mark.
  postable:
    r.skuStatus !== "archived" &&
    r.skuArchivedAt === null &&
    r.clientStatus !== "archived" &&
    r.clientArchivedAt === null &&
    !r.shippingOnly,
});

/** Rows whose code or name contains `q` in any letter case, or that hold it as a barcode (spec 0014 AC-6). */
function matches(q: string): SQL {
  const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  return sql`(
    ${s.skus.sku}::text ilike ${pattern}
    or ${s.skus.name} ilike ${pattern}
    or exists (select 1 from ${s.skuBarcodes} b
                where b.sku_id = ${s.skus.id} and b.removed_at is null and b.barcode = ${q})
  )`;
}

/** What the person reads for each refusal; none holds a value from the request. */
const REFUSED: Record<Exclude<StockRefusal, "LOCATION_NOT_FOUND">, string> = {
  CLIENT_NOT_FOUND: "Client not found",
  SKU_NOT_FOUND: "Product not found",
  CLIENT_ARCHIVED: "This client is archived",
  CLIENT_SHIPPING_ONLY: "This client is shipping only, so its stock is not tracked",
  SKU_ARCHIVED: "This product is archived",
  // Slice 2 brings corrections; until then there is nothing else to point to.
  OPENING_ALREADY_POSTED: "This product already has stock on record.",
};

/** The answer for a refused post, or the error as it is: a `500`. */
function toApiError(error: unknown): unknown {
  if (error instanceof StockInputError) {
    return new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
      issues: error.fields.map((path) => ({ path, code: "custom" })),
    });
  }
  if (error instanceof StockRequestKeyConflictError) {
    return new ApiError(409, error.code, "This request was already used for another stock change");
  }
  if (error instanceof InsufficientStockError) {
    return new ApiError(409, error.code, "Not enough stock on hand", {
      skuId: error.line.skuId,
      onHand: error.onHand,
    });
  }
  // The route passes the client's own default location, so a missing one is our fault.
  if (!(error instanceof StockRefusedError) || error.code === "LOCATION_NOT_FOUND") return error;
  const { code, line } = error;
  if (code === "CLIENT_NOT_FOUND") return clientNotFound();
  if (code === "SKU_NOT_FOUND") return productNotFound(line && { index: line.index });
  return new ApiError(409, code, REFUSED[code], line && { ...line });
}

/**
 * Stock (spec 0017): on hand per product, and the first count. Every query runs in the
 * caller's scope, so row level security decides which products exist for them. Writes go
 * through `postStock` only. Logs carry ids and counts, never a code, a name or a note.
 */
@Injectable()
export class StockService {
  readonly #log = new Logger("Stock");

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** `GET /stock` (AC-13): newest product first. Only products whose stock is tracked. */
  async list(actor: RequestAuth, query: StockListQuery): Promise<StockList> {
    const rows = await this.db.withScope(actor.scope, (tx) =>
      tx
        .select({ ...itemColumns, at: exactTime(s.skus.createdAt) })
        .from(s.skus)
        .innerJoin(s.clients, eq(s.clients.id, s.skus.clientId))
        .where(
          and(
            isNull(s.skus.archivedAt),
            ne(s.skus.status, "archived"),
            isNull(s.clients.archivedAt),
            ne(s.clients.status, "archived"),
            eq(s.clients.shippingOnly, false),
            query.clientId ? eq(s.skus.clientId, query.clientId) : undefined,
            query.q ? matches(query.q) : undefined,
            query.filter === "uncounted" ? uncounted : undefined,
            afterCursor(s.skus.createdAt, s.skus.id, query.cursor),
          ),
        )
        .orderBy(desc(s.skus.createdAt), desc(s.skus.id))
        .limit(query.limit + 1),
    );
    const { page, nextCursor } = toPage(rows, query.limit);
    return stockListSchema.parse({ items: page.map(toItem), nextCursor });
  }

  /** `GET /stock/:skuId` (AC-14): archived or not. A refused read writes no audit row. */
  async get(actor: RequestAuth, skuId: string): Promise<StockItem> {
    const [row] = await this.db.withScope(actor.scope, (tx) =>
      items(tx).where(eq(s.skus.id, skuId)),
    );
    if (!row) throw productNotFound();
    return stockItemSchema.parse(toItem(row));
  }

  /**
   * `POST /stock/opening` (AC-8): the first count of up to 200 products of one client, all or
   * nothing. The location is the client's warehouse's own, never the request's.
   */
  async open(
    actor: RequestAuth,
    key: string,
    input: OpeningStockInput,
  ): Promise<OpeningStockResult> {
    const orgId = actor.scope.orgId;
    const { clientId } = input;
    const result = await this.db
      .withScope(actor.scope, async (tx) => {
        const [client] = await tx
          .select({ warehouseId: s.clients.warehouseId })
          .from(s.clients)
          .where(eq(s.clients.id, clientId));
        if (!client) throw clientNotFound();
        const location = await defaultStockLocation(tx, client.warehouseId);
        const { repeated, movements } = await postStock(tx, {
          clientId,
          scanId: requestScanId(key),
          lines: input.lines.map(({ skuId, quantity }) => ({
            skuId,
            type: "opening",
            toLocationId: location.id,
            quantity,
          })),
        });
        const counts = {
          lineCount: movements.length,
          unitCount: movements.reduce((sum, m) => sum + m.qty, 0),
        };
        if (!repeated) {
          await recordAudit(tx, {
            action: "stock.opening_posted",
            orgId,
            clientId,
            targetId: clientId,
            details: counts,
          });
        }
        return openingStockResultSchema.parse({ repeated, ...counts });
      })
      .catch((error: unknown) => {
        throw toApiError(error);
      });
    if (!result.repeated) {
      this.#log.log({
        event: "stock.opening_posted",
        orgId,
        clientId,
        lineCount: result.lineCount,
        unitCount: result.unitCount,
      });
    }
    return result;
  }
}
