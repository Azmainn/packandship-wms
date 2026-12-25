import { HOLD_REASONS, type OrderFacts, RECHECK_CAUSES, transition } from "@pns/domain";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { emitEvent, recordAudit } from "../audit";
import type { Tx } from "../database";
import { clients, orderEvents, orderLines, orders, skus } from "../schema";
import type { OrderRow } from "./create";
import {
  OrderCommandInputError,
  OrderNotFoundError,
  OrderRequestKeyConflictError,
  OrderVersionConflictError,
} from "./errors";

type OrderEventRow = typeof orderEvents.$inferSelect;

/**
 * What the gates look at, read in the caller's transaction (spec 0013, Value sourcing).
 * Plain reads: a locking read of `clients` returns no rows under a client list scope.
 */
export async function readOrderFacts(tx: Tx, order: OrderRow): Promise<OrderFacts> {
  const [client] = await tx
    .select({ status: clients.status, shippingOnly: clients.shippingOnly })
    .from(clients)
    .where(and(eq(clients.id, order.clientId), eq(clients.orgId, order.orgId)));
  if (!client) throw new Error("the order's client is not readable in this scope");
  const lines = await tx
    .select({ skuId: skus.id, skuStatus: skus.status })
    .from(orderLines)
    .leftJoin(skus, and(eq(skus.id, orderLines.skuId), eq(skus.clientId, orderLines.clientId)))
    .where(eq(orderLines.orderId, order.id));
  return {
    source: order.source,
    channelPaid: order.channelPaid,
    addressComplete: order.addressProblems.length === 0,
    allLinesMapped: lines.length > 0 && lines.every((line) => line.skuStatus === "active"),
    clientActive: client.status === "active",
    shippingOnly: client.shippingOnly,
  };
}

const inputSchema = z.object({
  orderId: z.uuid(),
  /** The commands built so far. Who sent it comes from the transaction, never from here. */
  command: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("recheck"),
      cause: z.enum(RECHECK_CAUSES).exclude(["edited", "sku_mapping"]),
    }),
    z.object({ type: z.literal("hold"), reason: z.enum(HOLD_REASONS) }),
    z.object({ type: z.literal("release") }),
    z.object({ type: z.literal("cancel") }),
  ]),
  /** The version the user saw. Another one means the order changed since. */
  expectedVersion: z.number().int().min(1).optional(),
  /** The same key sent again returns the first result and writes nothing. */
  requestKey: z
    .string()
    .min(1)
    .max(200)
    .refine((key) => !key.includes("\u0000"))
    .optional(),
});
type OrderCommandInput = z.input<typeof inputSchema>;

function parseInput(raw: OrderCommandInput): z.output<typeof inputSchema> {
  const parsed = inputSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const fields = [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "input"))];
  // An id that is no id names no order, like one that does not exist.
  if (fields.length === 1 && fields[0] === "orderId") throw new OrderNotFoundError();
  throw new OrderCommandInputError(fields);
}

/**
 * The one writer of an order's status (spec 0013 AC-10, CLAUDE.md rule 3). In the caller's
 * transaction: lock the order, read the facts, ask `transition`, and when something changed
 * save it with one `order_events` row under the next version. When nothing changed it
 * writes nothing and `event` is null. Lock the order before anything else (stock rows too).
 * A repeated `requestKey` is answered before the version is compared. A hold, release or
 * cancel also writes its audit row. The caller's route checks its own action.
 */
export async function applyOrderCommand(
  tx: Tx,
  raw: OrderCommandInput,
): Promise<{ order: OrderRow; event: OrderEventRow | null; repeated: boolean }> {
  const { orderId, command, expectedVersion, requestKey } = parseInput(raw);
  const [locked] = await tx
    .select({ order: orders, userId: sql<string | null>`app.user_id()` })
    .from(orders)
    .where(eq(orders.id, orderId))
    .for("update");
  if (!locked) throw new OrderNotFoundError();
  const { order, userId } = locked;
  const reasonCode = command.type === "hold" ? command.reason : null;

  if (requestKey !== undefined) {
    const [first] = await tx
      .select()
      .from(orderEvents)
      .where(and(eq(orderEvents.orderId, order.id), eq(orderEvents.requestKey, requestKey)));
    if (first) {
      if (first.command !== command.type || first.reasonCode !== reasonCode) {
        throw new OrderRequestKeyConflictError();
      }
      return { order, event: first, repeated: true };
    }
  }
  if (expectedVersion !== undefined && expectedVersion !== order.orderVersion) {
    throw new OrderVersionConflictError(order.orderVersion);
  }

  const next = transition(
    {
      status: order.status,
      holdReason: order.holdReason,
      stockState: order.stockState,
      blockers: order.readinessBlockers,
      facts: await readOrderFacts(tx, order),
    },
    { ...command, actor: userId ? "user" : "system" },
  );
  if (!next.changed) return { order, event: null, repeated: false };

  const [updated] = await tx
    .update(orders)
    .set({
      status: next.status,
      holdReason: next.holdReason,
      ...(command.type === "hold" && { heldAt: sql`now()`, heldBy: userId }),
      ...(next.holdReason === null && { heldAt: null, heldBy: null }),
      stockState: next.stockState,
      readinessBlockers: [...next.blockers],
      orderVersion: sql`${orders.orderVersion} + 1`,
    })
    .where(eq(orders.id, order.id))
    .returning();
  if (!updated) throw new Error("order update returned no row");
  const { orgId, clientId } = order;
  const [event] = await tx
    .insert(orderEvents)
    .values({
      orgId,
      clientId,
      orderId: order.id,
      orderVersion: updated.orderVersion,
      command: command.type,
      cause: command.type === "recheck" ? command.cause : null,
      fromStatus: order.status,
      toStatus: updated.status,
      reasonCode,
      blockers: updated.readinessBlockers,
      requestKey: requestKey ?? null,
    })
    .returning();
  if (!event) throw new Error("order event insert returned no row");

  const target = { orgId, clientId, targetId: order.id };
  switch (command.type) {
    case "recheck":
      break; // An automatic move is in order_events only.
    case "hold":
      await recordAudit(tx, {
        ...target,
        action: "order.held",
        details: { reason: command.reason },
      });
      break;
    case "release":
      await recordAudit(tx, {
        ...target,
        action: "order.released",
        details: { toStatus: updated.status },
      });
      break;
    case "cancel":
      await recordAudit(tx, {
        ...target,
        action: "order.cancelled",
        details: { fromStatus: order.status },
      });
      await emitEvent(tx, {
        type: "order.cancelled",
        orgId,
        clientId,
        payload: { orderId: order.id },
      });
      break;
  }
  return { order: updated, event, repeated: false };
}
