import {
  checkAddress,
  isDirectOrderSource,
  normalizeShipTo,
  type OrderStatus,
  type RawShipTo,
} from "@pns/domain";
import { and, eq } from "drizzle-orm";
import { recordAudit } from "../audit";
import type { Tx } from "../database";
import type { DataProtection } from "../protection";
import { orderLines, orders, skus } from "../schema";
import { encryptShipTo } from "../ship-to";
import type { OrderRow } from "./create";
import { OrderEditRefusedError } from "./errors";
import { writeOrderFact } from "./write-fact";

/** Where an incomplete order waits. In any other status its facts are settled. */
const EDITABLE: readonly OrderStatus[] = ["NEW", "ON_HOLD"];

const COUNTRY = "US";

function refuseUnlessEditable(order: OrderRow): void {
  if (!EDITABLE.includes(order.status)) throw new OrderEditRefusedError("ORDER_NOT_EDITABLE");
}

/** Every edit names the version the person saw and one key per intent (spec 0019 AC-8). */
interface EditInput {
  orderId: string;
  expectedVersion: number;
  requestKey: string;
}

const audited = (order: OrderRow) => ({
  orgId: order.orgId,
  clientId: order.clientId,
  targetId: order.id,
});

/**
 * Replaces the whole ship to address of an order whose address has a problem, by a complete
 * one, and checks the order again (spec 0019 AC-3, AC-4), in the caller's transaction. A field
 * left out is stored as none. The earlier address is kept nowhere. A repeated key writes
 * nothing. The caller checks `orders.edit`.
 */
export async function replaceOrderAddress(
  tx: Tx,
  dp: DataProtection,
  input: EditInput & { shipTo: Omit<RawShipTo, "country"> },
): Promise<{ order: OrderRow; repeated: boolean }> {
  const { orderId, expectedVersion, requestKey } = input;
  const { order, repeated } = await writeOrderFact(
    tx,
    orderId,
    async (locked) => {
      refuseUnlessEditable(locked);
      if (locked.addressProblems.length === 0) {
        throw new OrderEditRefusedError("ADDRESS_ALREADY_COMPLETE");
      }
      const shipTo = normalizeShipTo({ ...input.shipTo, country: COUNTRY });
      const problems = checkAddress(shipTo, COUNTRY);
      if (problems.length > 0) throw new OrderEditRefusedError("ADDRESS_INCOMPLETE", problems);
      const owner = { orgId: locked.orgId, orderId: locked.id };
      await tx
        .update(orders)
        .set({
          ...encryptShipTo(dp, owner, { ...shipTo, country: COUNTRY }),
          addressProblems: [],
        })
        .where(eq(orders.id, locked.id));
      await recordAudit(tx, { ...audited(locked), action: "order.address_replaced" });
    },
    { cause: "edited" },
    { expectedVersion, requestKey: `edit:address:${requestKey}` },
  );
  return { order, repeated };
}

/**
 * Gives a product to a typed line that has none and checks the order again (spec 0019 AC-5,
 * AC-6), in the caller's transaction. Only the line's product changes, never its title or
 * quantity. Only on an order from a direct source: a store's lines are matched by its mapping
 * (feature 23). A repeated key writes nothing. The caller checks `orders.edit`.
 */
export async function matchOrderLine(
  tx: Tx,
  input: EditInput & { lineId: string; skuId: string },
): Promise<{ order: OrderRow; repeated: boolean }> {
  const { orderId, lineId, skuId, expectedVersion, requestKey } = input;
  const { order, repeated } = await writeOrderFact(
    tx,
    orderId,
    async (locked) => {
      refuseUnlessEditable(locked);
      const lines = await tx
        .select({ id: orderLines.id, skuId: orderLines.skuId })
        .from(orderLines)
        .where(eq(orderLines.orderId, locked.id));
      const line = lines.find(({ id }) => id === lineId.toLowerCase());
      if (!line) throw new OrderEditRefusedError("LINE_NOT_FOUND");
      if (!isDirectOrderSource(locked.source)) {
        throw new OrderEditRefusedError("LINE_MATCH_NOT_ALLOWED");
      }
      if (line.skuId !== null) throw new OrderEditRefusedError("LINE_ALREADY_MATCHED");
      const [sku] = await tx
        .select({ id: skus.id, status: skus.status })
        .from(skus)
        .where(and(eq(skus.id, skuId), eq(skus.clientId, locked.clientId)));
      if (!sku) throw new OrderEditRefusedError("SKU_NOT_FOUND");
      if (sku.status !== "active") throw new OrderEditRefusedError("SKU_NOT_ACTIVE");
      if (lines.some((other) => other.skuId === sku.id)) {
        throw new OrderEditRefusedError("SKU_ON_ORDER");
      }
      await tx.update(orderLines).set({ skuId: sku.id }).where(eq(orderLines.id, line.id));
      await recordAudit(tx, {
        ...audited(locked),
        action: "order.line_matched",
        details: { lineId: line.id, skuId: sku.id },
      });
    },
    { cause: "edited" },
    { expectedVersion, requestKey: `edit:line:${lineId.toLowerCase()}:${requestKey}` },
  );
  return { order, repeated };
}
