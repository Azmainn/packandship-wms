import { isDirectOrderSource, normalizeShipTo, readiness } from "@pns/domain";
import { importOrderInputSchema, type ImportOrderInput } from "@pns/shared";
import { and, eq, inArray } from "drizzle-orm";
import { emitEvent, recordAudit } from "../audit";
import type { Tx } from "../database";
import type { DataProtection } from "../protection";
import { clients, orderEvents, orders, skus, stores, warehouses } from "../schema";
import { applyOrderCommand } from "./command";
import { findOrderOnce, insertOrder, type OrderRow } from "./create";
import { ImportInputError, ImportRefusedError } from "./errors";
import { readOrderFacts } from "./facts";

/** The store and its client, or a refusal when they may not take this order. */
export async function readOpenStore(tx: Tx, storeId: string, source: string) {
  const [store] = await tx
    .select({
      orgId: stores.orgId,
      clientId: stores.clientId,
      warehouseId: clients.warehouseId,
      warehouseCountry: warehouses.country,
      channel: stores.channel,
      status: stores.status,
      clientStatus: clients.status,
    })
    .from(stores)
    .innerJoin(clients, and(eq(clients.id, stores.clientId), eq(clients.orgId, stores.orgId)))
    .innerJoin(warehouses, eq(warehouses.id, clients.warehouseId))
    .where(eq(stores.id, storeId));
  if (!store) throw new ImportRefusedError("STORE_NOT_FOUND");
  // A direct source lives only on the manual store, a channel's orders only on its own stores.
  if (store.channel !== (isDirectOrderSource(source) ? "manual" : source)) {
    throw new ImportRefusedError("SOURCE_STORE_MISMATCH");
  }
  if (store.status !== "active") throw new ImportRefusedError("STORE_NOT_ACTIVE");
  if (store.clientStatus === "archived") throw new ImportRefusedError("CLIENT_ARCHIVED");
  return store;
}

/**
 * An order as any source may send it, with its address as we store it. Anything else throws
 * `ImportInputError`.
 */
export function parseOrderInput(raw: ImportOrderInput) {
  const parsed = importOrderInputSchema.safeParse(raw);
  if (!parsed.success) {
    // An input that is no object at all has an empty path.
    const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "input");
    throw new ImportInputError([...new Set(fields)]);
  }
  const { country, ...address } = normalizeShipTo(parsed.data.shipTo);
  // The column holds two letters, so `Canada` is bad input; `CA` is kept and waits in New,
  // outside our area (spec 0022 AC-4).
  if (!country || !/^[A-Z]{2}$/.test(country)) throw new ImportInputError(["shipTo.country"]);
  return { ...parsed.data, shipTo: { ...address, country } };
}

/**
 * The one way an order is created, for every source (spec 0013 AC-13 to AC-15). Once per
 * `(store_id, source_id)`: a repeat returns the stored order and writes nothing. Bad input
 * throws `ImportInputError`; a store or client that may not take orders throws
 * `ImportRefusedError`. Both leave nothing behind, also when the caller catches the error
 * and commits other work. An incomplete, unpaid or unmatched order is kept and waits in New.
 * Each call keeps a lock and a savepoint until the caller commits, so a long file commits in
 * batches. The caller's route checks `orders.create`; row level security limits the store.
 */
export async function importOrder(
  tx: Tx,
  dp: DataProtection,
  raw: ImportOrderInput,
): Promise<{ order: OrderRow; created: boolean }> {
  const input = parseOrderInput(raw);

  // A savepoint: a refusal undoes the order, its number and its key.
  return tx.transaction(async (sp) => {
    const existing = await findOrderOnce(sp, input);
    if (existing) return { order: existing, created: false };

    // A fast refusal only. Another transaction may be changing this store or client.
    const store = await readOpenStore(sp, input.storeId, input.source);
    await checkSkus(sp, store.clientId, input.lines);

    // The insert's foreign keys wait for a command that holds the store or client row FOR
    // UPDATE, and make such a command wait for us. So what is read from here on is final.
    const inserted = await insertOrder(sp, dp, store, input);
    await readOpenStore(sp, input.storeId, input.source);
    const facts = await readOrderFacts(sp, inserted);
    const { blockers } = readiness({ ...facts, stockState: inserted.stockState }, "NEW");

    const [order] = await sp
      .update(orders)
      .set({ readinessBlockers: blockers })
      .where(eq(orders.id, inserted.id))
      .returning();
    if (!order) throw new Error("order update returned no row");
    const { orgId, clientId } = order;
    await sp.insert(orderEvents).values({
      orgId,
      clientId,
      orderId: order.id,
      orderVersion: order.orderVersion,
      command: "import",
      toStatus: order.status,
      blockers,
    });
    await recordAudit(sp, {
      action: "order.imported",
      orgId,
      clientId,
      targetId: order.id,
      details: { source: input.source },
    });
    await emitEvent(sp, {
      type: "order.imported",
      orgId,
      clientId,
      payload: { orderId: order.id, storeId: input.storeId, source: input.source },
    });
    if (blockers.length > 0) return { order, created: true };

    // No gate failed. A second event, so every history starts at New.
    const ready = await applyOrderCommand(sp, {
      orderId: order.id,
      command: { type: "recheck", cause: "imported" },
    });
    return { order: ready.order, created: true };
  });
}

/** Every SKU the input names must be one of this client's. */
async function checkSkus(
  tx: Tx,
  clientId: string,
  lines: readonly { skuId?: string | undefined }[],
) {
  const wanted = [...new Set(lines.flatMap((line) => line.skuId ?? []))];
  if (wanted.length === 0) return;
  const rows = await tx
    .select({ id: skus.id })
    .from(skus)
    .where(and(inArray(skus.id, wanted), eq(skus.clientId, clientId)));
  const found = new Set(rows.map((row) => row.id));
  const bad = lines.flatMap(({ skuId }, i) =>
    skuId !== undefined && !found.has(skuId) ? [`lines.${i}.skuId`] : [],
  );
  if (bad.length > 0) throw new ImportInputError(bad);
}
