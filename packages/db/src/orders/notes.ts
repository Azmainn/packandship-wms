import { randomUUID } from "node:crypto";
import {
  COMMAND_NOTE_TYPES,
  type NoteAuthorKind,
  noteBodySchema,
  ORDER_NOTE_TYPES,
  type OrderNoteType,
  resolveNoteVisibility,
} from "@pns/domain";
import { and, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../audit";
import type { Tx } from "../database";
import { type DataProtection, DataProtectionError } from "../protection";
import { orderEvents, orderNotes, orders, users } from "../schema";
import {
  NoteInputError,
  NoteRequestKeyConflictError,
  NoteTypeNotAllowedError,
  OrderNotFoundError,
} from "./errors";

/** Associated data: a text copied to another note or org does not decrypt. */
const bodyContext = (orgId: string, noteId: string) => `${orgId}:order_notes:${noteId}:body`;

const LATEST_TEXT_MAX = 140;
const LATEST_ORDERS_MAX = 100;

interface StoredText {
  id: string;
  orgId: string;
  bodyEnc: string | null;
}

/**
 * The plain text. One note that does not decrypt must not fail the page it is on: `unreadable`
 * is then why, as a code for the log, and null for a note that is fine or has no words.
 */
function readText(dp: DataProtection, row: StoredText) {
  if (row.bodyEnc === null) return { text: null, unreadable: null };
  try {
    const text = dp.decryptField(row.bodyEnc, bodyContext(row.orgId, row.id));
    return { text, unreadable: null };
  } catch (error) {
    if (error instanceof DataProtectionError) return { text: null, unreadable: error.code };
    throw error;
  }
}

/** Who writes, from the transaction and never from an input; the insert policy checks it. */
interface NoteAuthor {
  userId: string | null;
  kind: NoteAuthorKind;
}

/**
 * `side` is what `app.author_side()` says: null for a user or a role it does not know. A note
 * can't be taken back, so nobody writes one until their side is known. A mistake of ours, not
 * of the caller, so a plain error.
 */
export function noteAuthor(userId: string | null, side: NoteAuthorKind | null): NoteAuthor {
  if (side === null) throw new Error("the side of the note's author is unknown");
  return { userId, kind: side };
}

async function readNoteAuthor(tx: Tx): Promise<NoteAuthor> {
  const { rows } = await tx.execute<{ user_id: string | null; side: NoteAuthorKind | null }>(
    sql`select app.user_id() as user_id, app.author_side() as side`,
  );
  const row = rows[0];
  if (!row) throw new Error("the transaction's user could not be read");
  return noteAuthor(row.user_id, row.side);
}

const noteColumns = {
  id: orderNotes.id,
  orgId: orderNotes.orgId,
  type: orderNotes.type,
  bodyEnc: orderNotes.bodyEnc,
  visibleToClient: orderNotes.visibleToClient,
  createdAt: orderNotes.createdAt,
  // Only a hold reason names one; a cancellation request says it in its type.
  holdReason: sql<(typeof orderEvents.$inferSelect)["reasonCode"]>`case
    when ${orderNotes.type} = 'hold_reason' then ${orderEvents.reasonCode} end`,
};

const selectNotes = (tx: Tx) =>
  tx
    .select({
      ...noteColumns,
      authorKind: orderNotes.authorKind,
      authorName: users.name,
      // Exact, for the next page: a `Date` drops the microseconds.
      at: sql<string>`${orderNotes.createdAt}::text`,
    })
    .from(orderNotes)
    .leftJoin(users, eq(users.id, orderNotes.authorUserId))
    .leftJoin(orderEvents, eq(orderEvents.id, orderNotes.orderEventId))
    .$dynamic();

const toNote = (
  dp: DataProtection,
  { orgId, bodyEnc, ...row }: Awaited<ReturnType<typeof selectNotes>>[number],
) => ({ ...row, ...readText(dp, { id: row.id, orgId, bodyEnc }) });

/** A note as a reader gets it. For a client reader the author's name still needs shaping. */
export type OrderNote = ReturnType<typeof toNote>;

const addInputSchema = z.object({
  orderId: z.uuid(),
  type: z.enum(ORDER_NOTE_TYPES),
  body: noteBodySchema,
  visibleToClient: z.boolean().optional(),
  requestKey: z
    .string()
    .min(1)
    .max(200)
    .refine((key) => !key.includes("\u0000"))
    .optional(),
});

/**
 * Writes one note on an order (spec 0018 AC-5 to AC-8), in the caller's transaction and scope.
 * Notes can never be changed, so a `requestKey` makes a repeat safe: the same note comes back
 * with `created` false, and a different one throws. The types a hold, a cancel or a
 * cancellation request writes are refused: those come from `applyOrderCommand`. A new note
 * also writes its `order.note_added` audit row, a repeat none.
 *
 * The caller checks the permission and which types the person may pick (`noteTypesFor`).
 */
export async function addOrderNote(
  tx: Tx,
  dp: DataProtection,
  raw: z.input<typeof addInputSchema>,
): Promise<{ note: OrderNote; clientId: string; created: boolean }> {
  const parsed = addInputSchema.safeParse(raw);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "input"))];
    // An id that is no id names no order, like one that does not exist.
    if (fields.length === 1 && fields[0] === "orderId") throw new OrderNotFoundError();
    throw new NoteInputError(fields);
  }
  const { orderId, type, body, visibleToClient: asked, requestKey } = parsed.data;
  const [order] = await tx
    .select({ id: orders.id, orgId: orders.orgId, clientId: orders.clientId })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!order) throw new OrderNotFoundError();
  if ((COMMAND_NOTE_TYPES as readonly OrderNoteType[]).includes(type)) {
    throw new NoteTypeNotAllowedError();
  }
  const author = await readNoteAuthor(tx);
  const visibleToClient = resolveNoteVisibility({ type, authorKind: author.kind, asked });
  if (visibleToClient === null) throw new NoteInputError(["visibleToClient"]);

  const id = randomUUID();
  const inserted = await tx
    .insert(orderNotes)
    .values({
      id,
      orgId: order.orgId,
      clientId: order.clientId,
      orderId: order.id,
      type,
      bodyEnc: dp.encryptField(body, bodyContext(order.orgId, id)),
      visibleToClient,
      authorKind: author.kind,
      authorUserId: author.userId,
      requestKey: requestKey ?? null,
    })
    .onConflictDoNothing({
      target: [orderNotes.orderId, orderNotes.requestKey],
      where: sql`request_key IS NOT NULL`,
    })
    .returning({ id: orderNotes.id });
  const created = inserted.length === 1;
  const { clientId } = order;

  const [row] = await selectNotes(tx).where(
    created
      ? eq(orderNotes.id, id)
      : and(
          eq(orderNotes.orderId, order.id),
          eq(orderNotes.requestKey, requestKey ?? ""),
          sql`${orderNotes.authorUserId} is not distinct from ${author.userId}::uuid`,
        ),
  );
  const note = row && toNote(dp, row);
  if (created) {
    if (!note) throw new Error("the new note is not readable by its author");
    await recordAudit(tx, {
      action: "order.note_added",
      orgId: order.orgId,
      clientId,
      targetId: order.id,
      details: { type, visibleToClient },
    });
    return { note, clientId, created };
  }
  // No row: the key belongs to someone else's note, which this caller may not even see.
  if (note?.type !== type || note.text !== body || note.visibleToClient !== visibleToClient) {
    throw new NoteRequestKeyConflictError();
  }
  return { note, clientId, created };
}

/** What a hold, a cancel or a release says; no `body` means no words. */
export interface CommandNote {
  body?: string | undefined;
  visibleToClient?: boolean | undefined;
}

/**
 * The note of a command, written next to its event with the event's time (AC-11). Its type,
 * its visibility and its text were checked by `applyOrderCommand`, the only caller.
 */
export async function insertCommandNote(
  tx: Tx,
  dp: DataProtection | undefined,
  note: {
    event: Pick<typeof orderEvents.$inferSelect, "id" | "orgId" | "clientId" | "orderId">;
    at: SQL;
    author: NoteAuthor;
    type: OrderNoteType;
    visibleToClient: boolean;
    body: string | undefined;
  },
): Promise<void> {
  const { event, author, body } = note;
  const id = randomUUID();
  await tx.insert(orderNotes).values({
    id,
    orgId: event.orgId,
    clientId: event.clientId,
    orderId: event.orderId,
    type: note.type,
    bodyEnc: body === undefined ? null : encryptWith(dp, body, bodyContext(event.orgId, id)),
    visibleToClient: note.visibleToClient,
    authorKind: author.kind,
    authorUserId: author.userId,
    orderEventId: event.id,
    createdAt: note.at,
  });
}

function encryptWith(dp: DataProtection | undefined, text: string, context: string): string {
  if (!dp) throw new Error("a note's text needs the data protection keys");
  return dp.encryptField(text, context);
}

/**
 * Whether a repeated command carries the note its first try stored (AC-11). A caller must
 * never be told that a permanent record holds words it does not hold, so a stored text that
 * cannot be read counts as different.
 */
export async function isSameCommandNote(
  tx: Tx,
  dp: DataProtection | undefined,
  event: Pick<typeof orderEvents.$inferSelect, "id" | "actorUserId">,
  sent: CommandNote | undefined,
): Promise<boolean> {
  const { body, visibleToClient } = sent ?? {};
  const [stored] = await tx
    .select({
      id: orderNotes.id,
      orgId: orderNotes.orgId,
      bodyEnc: orderNotes.bodyEnc,
      visibleToClient: orderNotes.visibleToClient,
    })
    .from(orderNotes)
    .where(eq(orderNotes.orderEventId, event.id));
  if (!stored) {
    if (body !== undefined || visibleToClient !== undefined) return false;
    // Either there is none, or it is hidden from this client user. Their own note never is.
    const { rows } = await tx.execute<{ visible: boolean }>(
      sql`select not app.viewer_is_client()
                 or app.user_id() is not distinct from ${event.actorUserId}::uuid as visible`,
    );
    return rows[0]?.visible === true;
  }
  if (visibleToClient !== undefined && visibleToClient !== stored.visibleToClient) return false;
  if (body === undefined || stored.bodyEnc === null) {
    return body === undefined && stored.bodyEnc === null;
  }
  if (!dp) throw new Error("a note's text needs the data protection keys");
  return readText(dp, stored).text === body;
}

/** Which notes a reader gets. The database hides the same ones from client users again. */
type NoteAudience = "staff" | "client";
const readableBy = (audience: NoteAudience) =>
  audience === "client" ? eq(orderNotes.visibleToClient, true) : undefined;

/** Where a page ended: `at` and `id` of its last note. */
interface NoteCursor {
  at: string;
  id: string;
}

/**
 * An order's notes, newest first, at most `limit` after `after` (AC-9). An order outside the
 * scope has none; the caller answers "not found" from its own read of the order.
 */
export async function readOrderNotes(
  tx: Tx,
  dp: DataProtection,
  input: { orderId: string; audience: NoteAudience; after?: NoteCursor | undefined; limit: number },
): Promise<OrderNote[]> {
  const { orderId, audience, after, limit } = input;
  const rows = await selectNotes(tx)
    .where(
      and(
        eq(orderNotes.orderId, orderId),
        readableBy(audience),
        after
          ? sql`(${orderNotes.createdAt}, ${orderNotes.id}) < (${after.at}::timestamptz, ${after.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(orderNotes.createdAt), desc(orderNotes.id))
    .limit(limit);
  return rows.map((row) => toNote(dp, row));
}

/** One line for a list: no line breaks, at most 140 characters, no half of a pair at the cut. */
const toOneLine = (text: string) =>
  text
    .replace(/[\r\n]+/g, " ")
    .slice(0, LATEST_TEXT_MAX)
    .replace(/\p{Surrogate}$/u, "");

/**
 * The newest note the reader may see of each order of a page (AC-22), for at most 100 orders,
 * in one query that reads one note per order. An order without one is not in the map.
 */
export async function latestNotesFor(
  tx: Tx,
  dp: DataProtection,
  orderIds: readonly string[],
  audience: NoteAudience,
) {
  if (orderIds.length > LATEST_ORDERS_MAX) {
    throw new Error(`latestNotesFor takes at most ${LATEST_ORDERS_MAX} orders`);
  }
  const latest = tx
    .select({ ...noteColumns, holdReason: noteColumns.holdReason.as("note_hold_reason") })
    .from(orderNotes)
    .leftJoin(orderEvents, eq(orderEvents.id, orderNotes.orderEventId))
    .where(and(eq(orderNotes.orderId, orders.id), readableBy(audience)))
    .orderBy(desc(orderNotes.createdAt), desc(orderNotes.id))
    .limit(1)
    .as("latest");
  const rows = await tx
    .select({
      orderId: orders.id,
      note: {
        id: latest.id,
        orgId: latest.orgId,
        type: latest.type,
        bodyEnc: latest.bodyEnc,
        holdReason: latest.holdReason,
        createdAt: latest.createdAt,
      },
    })
    .from(orders)
    .crossJoinLateral(latest)
    .where(inArray(orders.id, [...orderIds]));
  return new Map(
    rows.map(({ orderId, note }) => {
      const { text, unreadable } = readText(dp, note);
      const { id, type, holdReason, createdAt } = note;
      const line = text === null ? null : toOneLine(text);
      return [orderId, { id, type, holdReason, text: line, unreadable, createdAt }];
    }),
  );
}
