import { Inject, Injectable, Logger } from "@nestjs/common";
import { emitEvent, recordAudit, schema as s, type Database, type Tx } from "@pns/db";
import type { SkuChangedField, SkuCreateInput, SkuEditInput } from "@pns/domain";
import { type Sku, type SkuList, skuListSchema, skuSchema } from "@pns/shared";
import { and, asc, desc, eq, inArray, isNull, ne, type SQL, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { afterCursor, exactTime, toPage } from "../common/cursor";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";

/** What an edit compares with. Named one by one, so a later column can come and go. */
const storedColumns = {
  clientId: s.skus.clientId,
  sku: s.skus.sku,
  name: s.skus.name,
  weightOz: s.skus.weightOz,
  lengthIn: s.skus.lengthIn,
  widthIn: s.skus.widthIn,
  heightIn: s.skus.heightIn,
  handlingFlags: s.skus.handlingFlags,
  reorderLevel: s.skus.reorderLevel,
  safetyStock: s.skus.safetyStock,
  status: s.skus.status,
  archivedAt: s.skus.archivedAt,
};
type StoredSku = Pick<typeof s.skus.$inferSelect, keyof typeof storedColumns>;

const notFound = () => new ApiError(404, "NOT_FOUND", "Product not found");
const clientArchived = () => new ApiError(409, "CLIENT_ARCHIVED", "This client is archived");
const codeTaken = () =>
  new ApiError(409, "SKU_CODE_TAKEN", "This SKU is already used for this client", {
    field: "sku",
  });

/** Archived means either mark. */
const isArchived = (row: { status: string; archivedAt: Date | null }) =>
  row.status === "archived" || row.archivedAt !== null;

/** A product's live barcodes, by the time they were added, then by their text. */
const liveBarcodes = sql<string[]>`(
  select coalesce(json_agg(b.barcode order by b.created_at, b.barcode collate "C"), '[]'::json)
    from ${s.skuBarcodes} b
   where b.sku_id = ${s.skus.id} and b.removed_at is null
)`;

const answerColumns = {
  id: s.skus.id,
  client: { id: s.clients.id, code: s.clients.code, name: s.clients.name },
  sku: s.skus.sku,
  name: s.skus.name,
  imageUrl: s.skus.imageUrl,
  barcodes: liveBarcodes,
  weightOz: s.skus.weightOz,
  lengthIn: s.skus.lengthIn,
  widthIn: s.skus.widthIn,
  heightIn: s.skus.heightIn,
  handlingFlags: s.skus.handlingFlags,
  reorderLevel: s.skus.reorderLevel,
  safetyStock: s.skus.safetyStock,
  status: s.skus.status,
  archivedAt: s.skus.archivedAt,
  createdAt: s.skus.createdAt,
  updatedAt: s.skus.updatedAt,
};

/** `numeric` comes back as text. */
const toNumber = (v: string | null) => (v === null ? null : Number(v));
const toNumeric = (v: number | null) => (v === null ? null : v.toFixed(2));

const answers = (tx: Tx) =>
  tx
    .select(answerColumns)
    .from(s.skus)
    .innerJoin(s.clients, eq(s.clients.id, s.skus.clientId))
    .$dynamic();

const toAnswer = (r: Awaited<ReturnType<typeof answers>>[number]) => ({
  ...r,
  weightOz: toNumber(r.weightOz),
  lengthIn: toNumber(r.lengthIn),
  widthIn: toNumber(r.widthIn),
  heightIn: toNumber(r.heightIn),
  // The same rule as an edit's refusal, so the screen never offers one that is refused.
  status: isArchived(r) ? ("archived" as const) : r.status,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/** One product in the caller's scope, or the same 404 for hidden and missing. */
async function readOne(tx: Tx, id: string): Promise<Sku> {
  const [row] = await answers(tx).where(eq(s.skus.id, id));
  if (!row) throw notFound();
  return skuSchema.parse(toAnswer(row));
}

/** Rows whose code or name contains `q` in any letter case, or that hold it as a barcode. */
function matches(q: string): SQL {
  const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  return sql`(
    ${s.skus.sku}::text ilike ${pattern}
    or ${s.skus.name} ilike ${pattern}
    or exists (select 1 from ${s.skuBarcodes} b
                where b.sku_id = ${s.skus.id} and b.removed_at is null and b.barcode = ${q})
  )`;
}

/** Postgres' own error behind a failed query. */
const pgErrorOf = (error: unknown) =>
  (error as { cause?: { code?: string; constraint?: string } } | null)?.cause;

/** True for Postgres' "unique violation" on `(client_id, sku)`. */
function isCodeTaken(error: unknown): boolean {
  const pg = pgErrorOf(error);
  return pg?.code === "23505" && pg.constraint === "skus_client_id_sku_key";
}

/** True when Postgres ended this transaction because two waited for each other. */
const isDeadlock = (error: unknown): boolean => pgErrorOf(error)?.code === "40P01";

/**
 * Adds `added` to the product. `sent` is the list from the request: a barcode that is live
 * on another product of the client is refused with its position there. In text order, so two
 * requests that only add the same barcodes wait for each other and do not deadlock. An edit
 * that also takes barcodes off still can: see `#write`.
 */
async function addBarcodes(
  tx: Tx,
  product: { orgId: string; clientId: string; skuId: string },
  added: readonly string[],
  sent: readonly string[],
): Promise<void> {
  for (const barcode of [...added].sort()) {
    const [row] = await tx
      .insert(s.skuBarcodes)
      .values({ ...product, barcode })
      .onConflictDoNothing({
        target: [s.skuBarcodes.clientId, s.skuBarcodes.barcode],
        where: sql`removed_at is null`,
      })
      .returning({ id: s.skuBarcodes.id });
    if (row) continue;
    const [holder] = await tx
      .select({ skuId: s.skuBarcodes.skuId })
      .from(s.skuBarcodes)
      .where(
        and(
          eq(s.skuBarcodes.clientId, product.clientId),
          eq(s.skuBarcodes.barcode, barcode),
          isNull(s.skuBarcodes.removedAt),
        ),
      );
    throw new ApiError(409, "BARCODE_TAKEN", "Another product already has this barcode", {
      field: "barcodes",
      index: sent.indexOf(barcode),
      ...(holder ? { skuId: holder.skuId } : {}),
    });
  }
}

/** The columns that differ from the stored row, and their names for the audit and the event. */
function diffOf(row: StoredSku, input: SkuEditInput) {
  const set: Partial<typeof s.skus.$inferInsert> = {};
  const changed: SkuChangedField[] = [];
  if (input.sku !== undefined && input.sku !== row.sku) {
    set.sku = input.sku;
    changed.push("sku");
  }
  if (input.name !== undefined && input.name !== row.name) {
    set.name = input.name;
    changed.push("name");
  }
  const measures = [
    ["weightOz", "weight_oz"],
    ["lengthIn", "length_in"],
    ["widthIn", "width_in"],
    ["heightIn", "height_in"],
  ] as const;
  for (const [key, field] of measures) {
    const next = input[key];
    if (next === undefined || next === toNumber(row[key])) continue;
    set[key] = toNumeric(next);
    changed.push(field);
  }
  if (input.handlingFlags !== undefined) {
    const before = new Set(row.handlingFlags);
    if (
      before.size !== input.handlingFlags.length ||
      input.handlingFlags.some((f) => !before.has(f))
    ) {
      set.handlingFlags = input.handlingFlags;
      changed.push("handling_flags");
    }
  }
  if (input.reorderLevel !== undefined && input.reorderLevel !== row.reorderLevel) {
    set.reorderLevel = input.reorderLevel;
    changed.push("reorder_level");
  }
  if (input.safetyStock !== undefined && input.safetyStock !== row.safetyStock) {
    set.safetyStock = input.safetyStock;
    changed.push("safety_stock");
  }
  return { set, changed };
}

/**
 * Products (spec 0014): create, read, search and edit. Every query runs in the caller's
 * scope, so row level security decides which products exist for them. The only writer of
 * `skus` and `sku_barcodes`. Logs carry ids, never a code, a name or a barcode.
 */
@Injectable()
export class SkusService {
  readonly #log = new Logger("Skus");

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /**
   * One transaction, run once more when Postgres ended it to break a deadlock: two edits
   * that trade a barcode or a code each wait for what the other gives up. Nothing of the
   * first run was kept, and the second reads everything again, so it gets the plain answer
   * (saved, or taken).
   */
  async #write<T>(actor: RequestAuth, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.db.withScope(actor.scope, fn);
    } catch (error) {
      if (!isDeadlock(error)) throw error;
      this.#log.warn({ event: "sku.write_retried", orgId: actor.scope.orgId });
      return this.db.withScope(actor.scope, fn);
    }
  }

  /** `POST /skus` (AC-1 to AC-5): the product, its barcodes, the audit row and the event. */
  async create(actor: RequestAuth, input: SkuCreateInput): Promise<Sku> {
    const orgId = actor.scope.orgId;
    const { clientId, barcodes } = input;
    const product = await this.#write(actor, async (tx) => {
      // A plain read: from a scope that lists clients, a locking one returns no row.
      const assertClientOpen = async () => {
        const [client] = await tx
          .select({ status: s.clients.status, archivedAt: s.clients.archivedAt })
          .from(s.clients)
          .where(eq(s.clients.id, clientId));
        if (!client) throw new ApiError(404, "NOT_FOUND", "Client not found");
        if (isArchived(client)) throw clientArchived();
      };
      await assertClientOpen();
      // A second create of the code waits here until the first commits: no row means taken.
      const [row] = await tx
        .insert(s.skus)
        .values({
          orgId,
          clientId,
          sku: input.sku,
          name: input.name,
          weightOz: toNumeric(input.weightOz),
          lengthIn: toNumeric(input.lengthIn),
          widthIn: toNumeric(input.widthIn),
          heightIn: toNumeric(input.heightIn),
          handlingFlags: input.handlingFlags,
          reorderLevel: input.reorderLevel,
          safetyStock: input.safetyStock,
        })
        .onConflictDoNothing({ target: [s.skus.clientId, s.skus.sku] })
        .returning({ id: s.skus.id });
      if (!row) throw codeTaken();
      // The insert's foreign key waited for an archive in flight, and holds off a later one,
      // so this second read is final (as `importOrder` does, spec 0013 AC-14).
      await assertClientOpen();
      const skuId = row.id;
      await addBarcodes(tx, { orgId, clientId, skuId }, barcodes, barcodes);
      await recordAudit(tx, {
        action: "sku.created",
        orgId,
        clientId,
        targetId: skuId,
        details: { barcodeCount: barcodes.length },
      });
      await emitEvent(tx, { type: "sku.created", orgId, clientId, payload: { skuId } });
      return readOne(tx, skuId);
    });
    this.#log.log({ event: "sku.created", orgId, clientId, skuId: product.id });
    return product;
  }

  /** `GET /skus` (AC-6): newest first; archived products and archived clients left out. */
  async list(
    actor: RequestAuth,
    query: {
      cursor?: string | undefined;
      limit: number;
      clientId?: string | undefined;
      q?: string | undefined;
    },
  ): Promise<SkuList> {
    const rows = await this.db.withScope(actor.scope, (tx) =>
      tx
        .select({ ...answerColumns, at: exactTime(s.skus.createdAt) })
        .from(s.skus)
        .innerJoin(s.clients, eq(s.clients.id, s.skus.clientId))
        .where(
          and(
            isNull(s.skus.archivedAt),
            ne(s.skus.status, "archived"),
            isNull(s.clients.archivedAt),
            ne(s.clients.status, "archived"),
            query.clientId ? eq(s.skus.clientId, query.clientId) : undefined,
            query.q ? matches(query.q) : undefined,
            afterCursor(s.skus.createdAt, s.skus.id, query.cursor),
          ),
        )
        .orderBy(desc(s.skus.createdAt), desc(s.skus.id))
        .limit(query.limit + 1),
    );
    const { page, nextCursor } = toPage(rows, query.limit);
    return skuListSchema.parse({ items: page.map(toAnswer), nextCursor });
  }

  /** `GET /skus/:id` (AC-7): archived or not. A refused read writes no audit row. */
  get(actor: RequestAuth, id: string): Promise<Sku> {
    return this.db.withScope(actor.scope, (tx) => readOne(tx, id));
  }

  /**
   * `PATCH /skus/:id` (AC-8). The row lock makes two edits of one product run one after the
   * other, so the difference is taken from what is really stored. An edit that changes
   * nothing writes nothing.
   */
  async edit(actor: RequestAuth, id: string, input: SkuEditInput): Promise<Sku> {
    const orgId = actor.scope.orgId;
    const { product, changed } = await this.#write(actor, async (tx) => {
      const [row] = await tx
        .select(storedColumns)
        .from(s.skus)
        .where(eq(s.skus.id, id))
        .for("update");
      if (!row) throw notFound();
      if (isArchived(row)) {
        throw new ApiError(409, "SKU_ARCHIVED", "This product is archived");
      }
      const { clientId } = row;
      const [client] = await tx
        .select({ status: s.clients.status, archivedAt: s.clients.archivedAt })
        .from(s.clients)
        .where(eq(s.clients.id, clientId));
      if (!client) throw notFound();
      if (isArchived(client)) throw clientArchived();

      const { set, changed } = diffOf(row, input);
      const { added, removed } = await this.#barcodeDiff(tx, id, input.barcodes);
      if (added.length + removed.length > 0) changed.push("barcodes");
      if (changed.length === 0) return { product: await readOne(tx, id), changed };

      // Always an update of the product itself, so `updated_at` moves for a barcode too.
      await tx
        .update(s.skus)
        .set({ name: row.name, ...set })
        .where(eq(s.skus.id, id))
        .catch((error: unknown) => {
          throw isCodeTaken(error) ? codeTaken() : error;
        });
      if (removed.length > 0) {
        await tx
          .update(s.skuBarcodes)
          .set({ removedAt: sql`now()` })
          .where(inArray(s.skuBarcodes.id, removed));
      }
      await addBarcodes(tx, { orgId, clientId, skuId: id }, added, input.barcodes ?? []);
      await recordAudit(tx, {
        action: "sku.updated",
        orgId,
        clientId,
        targetId: id,
        changedFields: changed,
        details: { barcodesAdded: added.length, barcodesRemoved: removed.length },
      });
      await emitEvent(tx, {
        type: "sku.updated",
        orgId,
        clientId,
        payload: { skuId: id, changedFields: changed },
      });
      return { product: await readOne(tx, id), changed };
    });
    if (changed.length > 0) {
      this.#log.log({ event: "sku.updated", orgId, clientId: product.client.id, skuId: id });
    }
    return product;
  }

  /** What a full new list adds, and the ids of the live rows it leaves out. */
  async #barcodeDiff(tx: Tx, skuId: string, next: readonly string[] | undefined) {
    if (next === undefined) return { added: [], removed: [] };
    const live = await tx
      .select({ id: s.skuBarcodes.id, barcode: s.skuBarcodes.barcode })
      .from(s.skuBarcodes)
      .where(and(eq(s.skuBarcodes.skuId, skuId), isNull(s.skuBarcodes.removedAt)))
      .orderBy(asc(s.skuBarcodes.id));
    const held = new Set(live.map((b) => b.barcode));
    return {
      added: next.filter((b) => !held.has(b)),
      removed: live.filter((b) => !next.includes(b.barcode)).map((b) => b.id),
    };
  }
}
