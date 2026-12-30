import {
  HOLD_REASONS,
  type NoteAuthorKind,
  noteTextSchema,
  noteTypeForCommand,
  ORDER_PARTS,
  RECHECK_CAUSES,
  resetsStock,
  resolveNoteVisibility,
  stockWanted,
  transition,
} from "@pns/domain";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { emitEvent, recordAudit } from "../audit";
import type { Tx } from "../database";
import type { DataProtection } from "../protection";
import { orderEvents, orders } from "../schema";
import type { OrderRow } from "./create";
import {
  OrderCommandInputError,
  OrderNotFoundError,
  OrderRequestKeyConflictError,
  OrderVersionConflictError,
} from "./errors";
import { lockOrder, readOrderFacts } from "./facts";
import { insertCommandNote, isSameCommandNote, noteAuthor } from "./notes";

type OrderEventRow = typeof orderEvents.$inferSelect;

const inputSchema = z
  .object({
    orderId: z.uuid(),
    /** The commands built so far. Who sent it comes from the transaction, never from here. */
    command: z.discriminatedUnion("type", [
      z.object({
        type: z.literal("recheck"),
        cause: z.enum(RECHECK_CAUSES),
        resetStock: z.boolean().optional(),
        /** Only of an `edited` one: what the edit changed (spec 0028 AC-5). */
        changedParts: z.array(z.enum(ORDER_PARTS)).readonly().optional(),
      }),
      z.object({ type: z.literal("stock_reserved") }),
      z.object({ type: z.literal("stock_short") }),
      z.object({ type: z.literal("hold"), reason: z.enum(HOLD_REASONS) }),
      z.object({ type: z.literal("release") }),
      z.object({ type: z.literal("cancel") }),
    ]),
    /**
     * The version the user saw. Another one means the order changed since. A release must
     * send it: a cancellation request may have replaced the hold the user read about, and a
     * release would lose it.
     */
    expectedVersion: z.number().int().min(1).optional(),
    /**
     * The same key sent again returns the first result and writes nothing. Only a command that
     * changed the order stores its key: a stock reset that changes nothing asks again each time.
     * A key used for another command, hold reason, recheck cause or note is refused, so a retry
     * sends the note it sent before. `resetStock` is not in the history, so a key reused with
     * only that changed counts as a repeat: a new change of the lines needs a new key.
     */
    requestKey: z
      .string()
      .min(1)
      .max(200)
      .refine((key) => !key.includes("\u0000"))
      .optional(),
    /**
     * What the person says with a hold, a cancel or a release (spec 0018). A cancel, a hold
     * with reason `other` and a release that sends a note need words; blank ones are none.
     */
    note: z
      .object({
        body: noteTextSchema.transform((text) => (text === "" ? undefined : text)).optional(),
        /** Left out: hidden, except from a client user and for a cancellation request. */
        visibleToClient: z.boolean().optional(),
      })
      .optional(),
  })
  .refine((input) => input.command.type !== "release" || input.expectedVersion !== undefined, {
    path: ["expectedVersion"],
    message: "A release names the version it is about",
  })
  .superRefine(({ command, note }, ctx) => {
    const refuse = (path: string[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    const type = noteTypeForCommand(command);
    if (type === null) {
      if (note) refuse(["note"], "This command takes no note");
      return;
    }
    const needsWords =
      command.type === "cancel" ||
      (command.type === "hold" && command.reason === "other") ||
      (command.type === "release" && note !== undefined);
    if (needsWords && note?.body === undefined) {
      refuse(["note", "body"], "This command needs its reason in words");
    }
    // What nobody may ask. A client user may ask less: checked once the actor is known.
    if (
      resolveNoteVisibility({ type, authorKind: "staff", asked: note?.visibleToClient }) === null
    ) {
      refuse(["note", "visibleToClient"], "The client always sees this note");
    }
  });
type ParsedInput = z.output<typeof inputSchema>;
type Release = Extract<ParsedInput["command"], { type: "release" }>;
type OrderCommandInput = Omit<ParsedInput, "command" | "expectedVersion"> &
  (
    | { command: Release; expectedVersion: number }
    | {
        command: Exclude<ParsedInput["command"], Release>;
        expectedVersion?: number | undefined;
      }
  );

function parseInput(raw: OrderCommandInput): ParsedInput {
  const parsed = inputSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const fields = [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "input"))];
  // An id that is no id names no order, like one that does not exist.
  if (fields.length === 1 && fields[0] === "orderId") throw new OrderNotFoundError();
  throw new OrderCommandInputError(fields);
}

/**
 * Who acts (no user for a system job) and when. Read after the order is locked: `now()` is the
 * start of the transaction, so one that waited for the lock would write a later version with
 * an earlier time. The time is text, because a `Date` drops the microseconds.
 */
async function readActorAndTime(tx: Tx) {
  const { rows } = await tx.execute<{
    user_id: string | null;
    side: NoteAuthorKind | null;
    at: string;
  }>(
    sql`select app.user_id() as user_id, app.author_side() as side,
               clock_timestamp()::text as at`,
  );
  const row = rows[0];
  if (!row) throw new Error("the transaction's user could not be read");
  const at: SQL = sql`${row.at}::timestamptz`;
  return { userId: row.user_id, side: row.side, at };
}

/**
 * The one writer of an order's status (spec 0013 AC-10, CLAUDE.md rule 3). In the caller's
 * transaction: lock the order, read the facts, ask `transition`, and when something changed
 * save it with one `order_events` row under the next version. When nothing changed it
 * writes nothing and `event` is null. Lock the order before anything else (stock rows too).
 * A repeated `requestKey` is answered before the version is compared, with the first event
 * and the order as it is now, which may have moved on since. A hold, release or
 * cancel also writes its audit row, and an order that comes to want stock asks for it, as one
 * does whose items changed while it held stock. The
 * caller's route checks its own action. Code that changed a fact uses `writeOrderFact`. The
 * recheck cause `imported` belongs to `importOrder` alone: it never asks for stock.
 *
 * Every hold and every cancel also writes its one `order_notes` row, and a release does when
 * it has words (spec 0018 AC-11); the database refuses a commit without it (`PO002`). `dp` is
 * needed exactly when `note` has text.
 */
export async function applyOrderCommand(
  tx: Tx,
  raw: OrderCommandInput,
  dp?: DataProtection,
): Promise<{ order: OrderRow; event: OrderEventRow | null; repeated: boolean }> {
  const { orderId, command, expectedVersion, requestKey, note } = parseInput(raw);
  if (note?.body !== undefined && !dp) {
    throw new Error("applyOrderCommand needs the data protection keys to write a note's text");
  }
  const noteType = noteTypeForCommand(command);
  const order = await lockOrder(tx, orderId);
  if (!order) throw new OrderNotFoundError();
  const reasonCode = command.type === "hold" ? command.reason : null;
  const cause = command.type === "recheck" ? command.cause : null;

  if (requestKey !== undefined) {
    const [first] = await tx
      .select()
      .from(orderEvents)
      .where(and(eq(orderEvents.orderId, order.id), eq(orderEvents.requestKey, requestKey)));
    if (first) {
      const same =
        first.command === command.type && first.reasonCode === reasonCode && first.cause === cause;
      if (!same || (noteType !== null && !(await isSameCommandNote(tx, dp, first, note)))) {
        throw new OrderRequestKeyConflictError();
      }
      return { order, event: first, repeated: true };
    }
  }
  if (expectedVersion !== undefined && expectedVersion !== order.orderVersion) {
    throw new OrderVersionConflictError(order.orderVersion);
  }

  const { userId, side, at } = await readActorAndTime(tx);
  // Refused here when the side is unknown, before the first write.
  const author = noteType === null ? null : noteAuthor(userId, side);
  const noteVisible =
    noteType !== null &&
    author !== null &&
    resolveNoteVisibility({
      type: noteType,
      authorKind: author.kind,
      asked: note?.visibleToClient,
    });
  // Only a client user who asked to hide their own note is left to refuse here.
  if (noteVisible === null) throw new OrderCommandInputError(["note.visibleToClient"]);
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
  const wantsNow = stockWanted(next, facts.shippingOnly);
  // An order that held stock for lines that changed, and does not want stock now, must give it
  // back: the same event, "look at this order's stock again" (spec 0021 AC-13).
  const mustGiveBack = !wantsNow && resetsStock(command) && order.stockState === "reserved";
  if (mayAsk && ((wantsNow && (!wanted || resetsStock(command))) || mustGiveBack)) {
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
      ...(command.type === "hold" && { heldAt: at, heldBy: userId }),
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
      cause,
      fromStatus: order.status,
      toStatus: updated.status,
      reasonCode,
      blockers: updated.readinessBlockers,
      requestKey: requestKey ?? null,
      changedParts: command.type === "recheck" ? [...(command.changedParts ?? [])] : [],
      occurredAt: at,
    })
    .returning();
  if (!event) throw new Error("order event insert returned no row");
  if (
    noteType !== null &&
    author !== null &&
    (command.type !== "release" || note?.body !== undefined)
  ) {
    await insertCommandNote(tx, dp, {
      event,
      at,
      author,
      type: noteType,
      visibleToClient: noteVisible,
      body: note?.body,
    });
  }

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
