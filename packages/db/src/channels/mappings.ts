import { EARLY_ORDER_STATUSES, type OrderStatus } from "@pns/domain";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { emitEvent, recordAudit } from "../audit";
import type { Tx } from "../database";
import { lockOrder } from "../orders/facts";
import { writeOrderFact } from "../orders/write-fact";
import {
  exceptions,
  orderLines,
  orders,
  skuMappings,
  skus,
  storeConnections,
  syncRuns,
} from "../schema";
import type { StoreRef } from "./connection";
import { ChannelRefusedError } from "./errors";
import { lockRunningRun } from "./runs";

/** One variant of a store, as a connector answers it. */
export interface VariantInput {
  productId: string;
  variantId: string;
  sku: string | null;
  title: string;
  imageUrl: string | null;
}

/**
 * Gives a product the variant's picture when it has none, or when it shows the one the store
 * has replaced (spec 0022 AC-13). Never over a picture from anywhere else.
 */
async function giveImage(
  tx: Tx,
  skuId: string,
  { imageUrl, replaced }: { imageUrl: string | null; replaced: string | null },
): Promise<void> {
  if (imageUrl === null && replaced === null) return;
  await tx
    .update(skus)
    .set({ imageUrl })
    .where(
      and(
        eq(skus.id, skuId),
        sql`${skus.imageUrl} is distinct from ${imageUrl}::text`,
        replaced === null
          ? isNull(skus.imageUrl)
          : or(isNull(skus.imageUrl), eq(skus.imageUrl, replaced)),
      ),
    );
}

/**
 * Stores one page of a store's variants and moves the run to `next` (AC-12), all or nothing.
 * A variant without a product gets the client's active one with exactly its SKU text, unless a
 * person took its match off. No product is ever made here. False when the run has ended meanwhile.
 */
export async function saveVariantPage(
  tx: Tx,
  ref: StoreRef,
  runId: string,
  page: { shopId: string; variants: readonly VariantInput[]; next: string | null },
): Promise<boolean> {
  const { orgId, clientId, storeId } = ref;
  if (!(await lockRunningRun(tx, ref, runId, "products"))) return false;
  await tx
    .update(storeConnections)
    .set({ externalShopId: page.shopId })
    .where(
      and(
        eq(storeConnections.storeId, storeId),
        sql`${storeConnections.externalShopId} is distinct from ${page.shopId}::text`,
      ),
    );
  // Shopify answers each variant once; a repeat on one page would break the insert below.
  const variants = [...new Map(page.variants.map((v) => [v.variantId, v])).values()];
  let added = 0;
  if (variants.length > 0) {
    const before = await tx
      .select({ variantId: skuMappings.externalVariantId, imageUrl: skuMappings.imageUrl })
      .from(skuMappings)
      .where(
        and(
          eq(skuMappings.storeId, storeId),
          inArray(
            skuMappings.externalVariantId,
            variants.map((v) => v.variantId),
          ),
        ),
      );
    const pictures = new Map(before.map((row) => [row.variantId, row.imageUrl]));
    added = variants.length - before.length;
    const rows = await tx
      .insert(skuMappings)
      .values(
        variants.map((v) => ({
          orgId,
          clientId,
          storeId,
          externalProductId: v.productId,
          externalVariantId: v.variantId,
          externalSku: v.sku,
          title: v.title,
          imageUrl: v.imageUrl,
          lastSeenAt: sql`now()`,
        })),
      )
      .onConflictDoUpdate({
        target: [skuMappings.storeId, skuMappings.externalVariantId],
        set: {
          externalProductId: sql`excluded.external_product_id`,
          externalSku: sql`excluded.external_sku`,
          title: sql`excluded.title`,
          imageUrl: sql`excluded.image_url`,
          lastSeenAt: sql`excluded.last_seen_at`,
        },
      })
      .returning();
    const byItself = (row: (typeof rows)[number]) => row.skuId === null && row.autoMatch;
    const codes = rows.flatMap((row) => (byItself(row) ? (row.externalSku ?? []) : []));
    // As text: the column ignores letter case, and "exactly" here does not.
    const products =
      codes.length === 0
        ? []
        : await tx
            .select({ id: skus.id, code: sql<string>`${skus.sku}::text` })
            .from(skus)
            .where(
              and(
                eq(skus.clientId, clientId),
                eq(skus.status, "active"),
                inArray(sql`${skus.sku}::text`, codes),
              ),
            );
    const byCode = new Map(products.map((product) => [product.code, product.id]));
    const matches = rows.flatMap((row) => {
      const matched = byItself(row) ? byCode.get(row.externalSku ?? "") : row.skuId;
      return matched ? [{ row, matched }] : [];
    });
    // Products are locked by id everywhere, so two writers never wait for each other.
    matches.sort((a, b) => (a.matched < b.matched ? -1 : 1));
    for (const { row, matched } of matches) {
      if (row.skuId === null) {
        await tx
          .update(skuMappings)
          .set({ skuId: matched, matchedBy: null, matchedAt: sql`now()` })
          .where(eq(skuMappings.id, row.id));
      }
      await giveImage(tx, matched, {
        imageUrl: row.imageUrl,
        replaced: pictures.get(row.externalVariantId) ?? null,
      });
    }
  }
  await tx
    .update(syncRuns)
    .set({
      cursor: page.next,
      seen: sql`${syncRuns.seen} + ${variants.length}`,
      created: sql`${syncRuns.created} + ${added}`,
      alreadyThere: sql`${syncRuns.alreadyThere} + ${variants.length - added}`,
    })
    .where(eq(syncRuns.id, runId));
  return true;
}

/** Ends a run that read everything. False when it had ended before. */
export async function finishProductsRun(tx: Tx, ref: StoreRef, runId: string): Promise<boolean> {
  const run = await lockRunningRun(tx, ref, runId, "products");
  if (!run) return false;
  await tx
    .update(syncRuns)
    .set({ status: "done", finishedAt: sql`now()` })
    .where(eq(syncRuns.id, runId));
  // Reading works again, so nobody has to look at an earlier failure.
  await tx
    .update(exceptions)
    .set({ resolvedAt: sql`now()` })
    .where(
      and(
        eq(exceptions.storeId, ref.storeId),
        eq(exceptions.kind, "store_sync_failed"),
        eq(exceptions.sourceRef, "products"),
        isNull(exceptions.resolvedAt),
      ),
    );
  const unmatched = await tx.$count(
    skuMappings,
    and(eq(skuMappings.storeId, ref.storeId), isNull(skuMappings.skuId)),
  );
  await recordAudit(tx, {
    action: "store.products_read",
    orgId: ref.orgId,
    clientId: ref.clientId,
    targetId: ref.storeId,
    details: { seen: run.seen, added: run.created, unmatched },
  });
  return true;
}

const EARLY: readonly OrderStatus[] = EARLY_ORDER_STATUSES;

/** The lines a mapping still changes: those without a product, or for one mapping another one. */
const changesLine = (mappingId: string | undefined) =>
  and(
    isNull(orderLines.removedAt),
    sql`${skuMappings.skuId} is not null`,
    mappingId === undefined
      ? isNull(orderLines.skuId)
      : and(
          eq(skuMappings.id, mappingId),
          sql`${orderLines.skuId} is distinct from ${skuMappings.skuId}`,
        ),
  );

/**
 * The orders of a store with a line that its mapping can give a product (AC-13): the line's
 * variant is matched, and the line has no product or, for one mapping, another one. Only orders
 * that are still being checked: a product is never changed under a batch or a label.
 */
export async function listOrdersToMatch(
  tx: Tx,
  ref: StoreRef,
  { mappingId, after, limit }: { mappingId?: string; after: string | null; limit: number },
): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ id: orders.id })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .innerJoin(
      skuMappings,
      and(
        eq(skuMappings.storeId, orders.storeId),
        eq(skuMappings.externalVariantId, orderLines.externalVariantId),
      ),
    )
    .where(
      and(
        eq(orders.storeId, ref.storeId),
        inArray(orders.status, [...EARLY]),
        changesLine(mappingId),
        after === null ? undefined : sql`${orders.id} > ${after}::uuid`,
      ),
    )
    .orderBy(orders.id)
    .limit(limit);
  return rows.map(({ id }) => id);
}

/**
 * Gives an order's lines the products of the store's mapping and checks the order again. With
 * `mappingId` only the lines of that variant, also over an earlier product. What the list above
 * saw may have changed, so it looks again under the order's lock: false when no line changes,
 * and then nothing is written.
 */
export async function matchOrderToStore(
  tx: Tx,
  orderId: string,
  mappingId?: string,
): Promise<boolean> {
  const order = await lockOrder(tx, orderId);
  if (!order || !EARLY.includes(order.status)) return false;
  const lines = await tx
    .select({ id: orderLines.id, skuId: sql<string>`${skuMappings.skuId}` })
    .from(orderLines)
    .innerJoin(skuMappings, eq(skuMappings.externalVariantId, orderLines.externalVariantId))
    .where(
      and(
        eq(orderLines.orderId, order.id),
        eq(skuMappings.storeId, order.storeId),
        changesLine(mappingId),
      ),
    );
  if (lines.length === 0) return false;
  await writeOrderFact(
    tx,
    orderId,
    async () => {
      for (const { id, skuId } of lines) {
        await tx.update(orderLines).set({ skuId }).where(eq(orderLines.id, id));
      }
    },
    { cause: "sku_mapping" },
  );
  return true;
}

/**
 * Matches a variant to one of the client's active products by hand, or takes the match off
 * (AC-13). A match gives the product the variant's picture and sends the event from which a job
 * gives the product to the open orders. An unmatch changes no order, and stays: no later reading
 * matches the variant again, only a person does (Ayaz, 28 Dec 2026). False when nothing changed.
 */
export async function setMapping(
  tx: Tx,
  ref: StoreRef,
  input: { mappingId: string; skuId: string | null; userId: string },
): Promise<boolean> {
  const { orgId, clientId, storeId } = ref;
  const { mappingId, skuId, userId } = input;
  const [mapping] = await tx
    .select()
    .from(skuMappings)
    .where(
      and(
        eq(skuMappings.id, mappingId),
        eq(skuMappings.storeId, storeId),
        eq(skuMappings.clientId, clientId),
      ),
    )
    .for("update");
  if (!mapping) throw new ChannelRefusedError("MAPPING_NOT_FOUND");
  if (skuId !== null) {
    const [sku] = await tx
      .select({ status: skus.status })
      .from(skus)
      .where(and(eq(skus.id, skuId), eq(skus.clientId, clientId)));
    if (!sku) throw new ChannelRefusedError("SKU_NOT_FOUND");
    if (sku.status !== "active") throw new ChannelRefusedError("SKU_NOT_ACTIVE");
  }
  if (mapping.skuId === skuId) return false;
  await tx
    .update(skuMappings)
    .set(
      skuId === null
        ? { skuId, matchedBy: null, matchedAt: null, autoMatch: false }
        : { skuId, matchedBy: userId, matchedAt: sql`now()`, autoMatch: true },
    )
    .where(eq(skuMappings.id, mappingId));
  if (skuId === null) {
    await recordAudit(tx, {
      action: "sku_mapping.unmatched",
      orgId,
      clientId,
      targetId: mappingId,
      details: { storeId, skuId: mapping.skuId! },
    });
    return true;
  }
  await giveImage(tx, skuId, { imageUrl: mapping.imageUrl, replaced: null });
  await recordAudit(tx, {
    action: "sku_mapping.matched",
    orgId,
    clientId,
    targetId: mappingId,
    details: { storeId, skuId },
  });
  await emitEvent(tx, {
    type: "sku_mapping.matched",
    orgId,
    clientId,
    payload: { mappingId, storeId, skuId },
  });
  return true;
}
