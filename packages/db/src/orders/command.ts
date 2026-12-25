import { HOLD_REASONS, RECHECK_CAUSES, resetsStock, stockWanted, transition } from "@pns/domain";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { emitEvent, recordAudit } from "../audit";
import type { Tx } from "../database";
import { orderEvents, orders } from "../schema";
import type { OrderRow } from "./create";
import {
  OrderCommandInputError,
  OrderNotFoundError,
  OrderRequestKeyConflictError,
  OrderVersionConflictError,
} from "./errors";
import { lockOrder, readOrderFacts } from "./facts";

type OrderEventRow = typeof orderEvents.$inferSelect;

const inputSchema = z.object({
  orderId: z.uuid(),
  /** The commands built so far. Who sent it comes from the transaction, never from here. */
  command: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("recheck"),
      cause: z.enum(RECHECK_CAUSES),
      resetStock: z.boolean().optional(),
    }),
    z.object({ type: z.literal("stock_reserved") }),
    z.object({ type: z.literal("stock_short") }),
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

/** The transaction's user, or null for a system job. */
async function readUserId(tx: Tx): Promise<string | null> {
  const { rows } = await tx.execute<{ id: string | null }>(sql`select app.user_id() as id`);
  return rows[0]?.id ?? null;
}

/**
 * The one writer of an order's status (spec 0013 AC-10, CLAUDE.md rule 3). In the caller's
 * transaction: lock the order, read the facts, ask `transition`, and when something changed
 * save it with one `order_events` row under the next version. When nothing changed it
 * writes nothing and `event` is null. Lock the order before anything else (stock rows too).
 * A repeated `requestKey` is answered before the version is compared. A hold, release or
 * cancel also writes its audit row, and an order that comes to want stock asks for it. The
 * caller's route checks its own action. Code that changed a fact uses `writeOrderFact`.
 */
export async function applyOrderCommand(
  tx: Tx,
  raw: OrderCommandInput,
): Promise<{ order: OrderRow; event: OrderEventRow | null; repeated: boolean }> {
  const { orderId, command, expectedVersion, requestKey } = parseInput(raw);
  const order = await lockOrder(tx, orderId);
  if (!order) throw new OrderNotFoundError();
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

  const userId = await readUserId(tx);
  const facts = await readOrderFacts(tx, order);
  const next = transition(
    {
      status: order.status,
      holdReason: order.holdReason,
      stockState: order.stockState,
      blockers: order.readinessBlockers,
      facts,
    },
    { ...command, actor: userId ? "user" : "system" },
  );
  // The import and the stock answers never ask: order.imported already did, and an answer
  // comes from the stock module itself. A reset asks again even when the order wanted stock
  // before, because what it wants may have changed (AC-18).
  const mayAsk =
    command.type !== "stock_reserved" &&
    command.type !== "stock_short" &&
    !(command.type === "recheck" && command.cause === "imported");
  const wanted = stockWanted(
    { status: order.status, blockers: order.readinessBlockers },
    facts.shippingOnly,
  );
  if (mayAsk && stockWanted(next, facts.shippingOnly) && (!wanted || resetsStock(command))) {
    await emitEvent(tx, {
      type: "order.stock_needed",
      orgId: order.orgId,
      clientId: order.clientId,
      payload: { orderId: order.id },
    });
  }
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
    case "stock_reserved":
    case "stock_short":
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
