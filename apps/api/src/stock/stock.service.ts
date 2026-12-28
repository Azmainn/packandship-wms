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
import type { OpeningStockInput, StockCorrectionInput } from "@pns/domain";
import {
  type OpeningStockResult,
  openingStockResultSchema,
  type StockCorrectionResult,
  stockCorrectionResultSchema,
  type StockItem,
  stockItemSchema,
  type StockList,
  stockListSchema,
  type StockMovementList,
  stockMovementListSchema,
} from "@pns/shared";
import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { afterCursor, exactTime, toPage } from "../common/cursor";
import { ApiError } from "../common/errors";
import { matchesProduct } from "../common/product-search";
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

const reserved = sql`coalesce((
  select sum(r.qty) from ${s.reservations} r
  where r.sku_id = ${s.skus.id} and r.status = 'active'
), 0)`.mapWith(Number);
/** `availableUnits` of the domain, in SQL so that a page is one query; a test compares the two. */
const available = sql`greatest(0, coalesce((
  select sum(b.on_hand) from ${s.stockBalances} b
  join ${s.locations} l on l.id = b.location_id
  where b.sku_id = ${s.skus.id} and l.warehouse_id = ${s.clients.warehouseId}
    and l.type = 'sellable'
), 0) - ${reserved} - ${s.skus.safetyStock})`.mapWith(Number);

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
  reserved,
  available,
  safetyStock: s.skus.safetyStock,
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
  reserved: r.reserved,
  available: r.available,
  safetyStock: r.safetyStock,
  counted: r.counted,
  // The same rule as a post's refusal. Archived means either mark.
  postable:
    r.skuStatus !== "archived" &&
    r.skuArchivedAt === null &&
    r.clientStatus !== "archived" &&
    r.clientArchivedAt === null &&
    !r.shippingOnly,
});

/** What the person reads for each refusal; none holds a value from the request. */
const REFUSED: Record<Exclude<StockRefusal, "LOCATION_NOT_FOUND">, string> = {
  CLIENT_NOT_FOUND: "Client not found",
  SKU_NOT_FOUND: "Product not found",
  CLIENT_ARCHIVED: "This client is archived",
  CLIENT_SHIPPING_ONLY: "This client is shipping only, so its stock is not tracked",
  SKU_ARCHIVED: "This product is archived",
  OPENING_ALREADY_POSTED: "This product already has stock on record. Correct it instead.",
};

/**
 * The answer for a refused post, or the error as it is: a `500`. The place of the refused line
 * is given only when the request had lines.
 */
function toApiError(error: unknown, hasLines: boolean): unknown {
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
  const { code } = error;
  const line = hasLines ? error.line : undefined;
  if (code === "CLIENT_NOT_FOUND") return clientNotFound();
  if (code === "SKU_NOT_FOUND") return productNotFound(line && { index: line.index });
  return new ApiError(409, code, REFUSED[code], line && { ...line });
}

/** One product in the caller's scope, or the same 404 for hidden and missing. */
async function readItem(tx: Tx, skuId: string): Promise<StockItem> {
  const [row] = await items(tx).where(eq(s.skus.id, skuId));
  if (!row) throw productNotFound();
  return stockItemSchema.parse(toItem(row));
}

/**
 * Stock (spec 0017): on hand, reserved and available (spec 0021) per product, the first count, corrections and the history. Every query runs in the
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
            query.q ? matchesProduct(query.q) : undefined,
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
  get(actor: RequestAuth, skuId: string): Promise<StockItem> {
    return this.db.withScope(actor.scope, (tx) => readItem(tx, skuId));
  }

  /** `GET /stock/:skuId/movements` (AC-15): the product's history, newest first. */
  async movements(
    actor: RequestAuth,
    skuId: string,
    query: { cursor?: string | undefined; limit: number },
  ): Promise<StockMovementList> {
    const m = s.stockMovements;
    const rows = await this.db.withScope(actor.scope, async (tx) => {
      // First, so a hidden product is a 404 and not an empty history.
      const [product] = await tx.select({ id: s.skus.id }).from(s.skus).where(eq(s.skus.id, skuId));
      if (!product) throw productNotFound();
      return tx
        .select({
          id: m.id,
          type: m.type,
          toLocationId: m.toLocationId,
          quantity: m.qty,
          reason: m.reasonCode,
          note: m.note,
          actorId: m.actorUserId,
          actorName: s.users.name,
          createdAt: m.createdAt,
          at: exactTime(m.createdAt),
        })
        .from(m)
        .leftJoin(s.users, eq(s.users.id, m.actorUserId))
        .where(and(eq(m.skuId, skuId), afterCursor(m.createdAt, m.id, query.cursor)))
        .orderBy(desc(m.createdAt), desc(m.id))
        .limit(query.limit + 1);
    });
    const { page, nextCursor } = toPage(rows, query.limit);
    return stockMovementListSchema.parse({
      items: page.map((r) => ({
        ...r,
        direction: r.toLocationId === null ? "out" : "in",
        actor: r.actorId === null ? null : { id: r.actorId, name: r.actorName },
        createdAt: r.createdAt.toISOString(),
      })),
      nextCursor,
    });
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
        throw toApiError(error, true);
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

  /**
   * `POST /stock/adjustments` (AC-10): units added to or taken off one product, with a reason,
   * at the default location of its client's warehouse. The client comes from the product. The
   * audit row says why and how much; the note stays in the ledger.
   */
  async correct(
    actor: RequestAuth,
    key: string,
    input: StockCorrectionInput,
  ): Promise<StockCorrectionResult> {
    const orgId = actor.scope.orgId;
    const { skuId, direction, quantity, reason } = input;
    const result = await this.db
      .withScope(actor.scope, async (tx) => {
        const [product] = await tx
          .select({ clientId: s.skus.clientId, warehouseId: s.clients.warehouseId })
          .from(s.skus)
          .innerJoin(s.clients, eq(s.clients.id, s.skus.clientId))
          .where(eq(s.skus.id, skuId));
        if (!product) throw productNotFound();
        const { clientId } = product;
        const location = await defaultStockLocation(tx, product.warehouseId);
        const { repeated } = await postStock(tx, {
          clientId,
          scanId: requestScanId(key),
          lines: [
            {
              skuId,
              type: "adjustment",
              ...(direction === "add"
                ? { toLocationId: location.id }
                : { fromLocationId: location.id }),
              quantity,
              reasonCode: reason,
              note: input.note,
            },
          ],
        });
        if (!repeated) {
          await recordAudit(tx, {
            action: "stock.adjusted",
            orgId,
            clientId,
            targetId: skuId,
            details: { reason, direction, quantity },
          });
        }
        return stockCorrectionResultSchema.parse({ repeated, item: await readItem(tx, skuId) });
      })
      .catch((error: unknown) => {
        throw toApiError(error, false);
      });
    if (!result.repeated) {
      this.#log.log({
        event: "stock.adjusted",
        orgId,
        clientId: result.item.client.id,
        skuId,
        reason,
        direction,
        quantity,
      });
    }
    return result;
  }
}
