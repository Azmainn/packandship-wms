import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  addOrderNote,
  type Database,
  type DataProtection,
  NoteInputError,
  NoteRequestKeyConflictError,
  NoteTypeNotAllowedError,
  type OrderNote,
  OrderNotFoundError,
  readOrderNotes,
  readStockNumbers,
  replacedHoldReason,
  schema as s,
  type Tx,
} from "@pns/db";
import {
  describeOrderEvent,
  isDirectOrderSource,
  type NoteAuthorKind,
  noteTypesFor,
  type Role,
  roleKind,
} from "@pns/domain";
import {
  type NoteCreateInput,
  type OrderDetail,
  orderDetailSchema,
  type OrderHistoryPage,
  orderHistoryPageSchema,
  orderNoteClientSchema,
  orderNoteSchema,
  orderNotesClientPageSchema,
  type OrderNotesPage,
  orderNotesPageSchema,
  type OrderNoteView,
} from "@pns/shared";
import { and, asc, desc, eq, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { RequestAuth } from "../auth/request-auth";
import { decodeCursor, toPage } from "../common/cursor";
import { ApiError } from "../common/errors";
import { DATA_PROTECTION, DATABASE } from "../infra.module";
import { actorsFor, audienceOf, tryShipTo, UnreadableReports } from "./order-reader";

const typeNotAllowed = () =>
  new ApiError(422, "NOTE_TYPE_NOT_ALLOWED", "You can't add this type of note");

/** The answer for a refused note, or the error as it is: a `500`. */
function toApiError(error: unknown): unknown {
  if (error instanceof OrderNotFoundError) return new ApiError(404, "NOT_FOUND", error.message);
  if (error instanceof NoteTypeNotAllowedError) return typeNotAllowed();
  if (error instanceof NoteRequestKeyConflictError) {
    return new ApiError(409, error.code, "This request was already used for another note");
  }
  if (error instanceof NoteInputError) {
    return new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
      issues: error.fields.map((path) => ({ path, code: "custom" })),
    });
  }
  return error;
}

/** What the drawer reads of an order. Not the search hashes of its address, nor its source's id. */
const orderColumns = {
  id: s.orders.id,
  orgId: s.orders.orgId,
  number: s.orders.number,
  status: s.orders.status,
  orderVersion: s.orders.orderVersion,
  source: s.orders.source,
  placedAt: s.orders.placedAt,
  warehouseId: s.orders.warehouseId,
  servicePromise: s.orders.servicePromise,
  tags: s.orders.tags,
  channelPaid: s.orders.channelPaid,
  stockState: s.orders.stockState,
  readinessBlockers: s.orders.readinessBlockers,
  addressProblems: s.orders.addressProblems,
  holdReason: s.orders.holdReason,
  heldAt: s.orders.heldAt,
  shipToNameEnc: s.orders.shipToNameEnc,
  shipToCompanyEnc: s.orders.shipToCompanyEnc,
  shipToAddress1Enc: s.orders.shipToAddress1Enc,
  shipToAddress2Enc: s.orders.shipToAddress2Enc,
  shipToCityEnc: s.orders.shipToCityEnc,
  shipToRegionEnc: s.orders.shipToRegionEnc,
  shipToPostalCodeEnc: s.orders.shipToPostalCodeEnc,
  shipToEmailEnc: s.orders.shipToEmailEnc,
  shipToPhoneEnc: s.orders.shipToPhoneEnc,
  shipToCountry: s.orders.shipToCountry,
};

/** The history pages by the order's version, which has no gaps; `common/cursor.ts` pages by time. */
const versionSchema = z.tuple([z.number().int().min(1).max(2_147_483_647)]);
const encodeVersion = (version: number) =>
  Buffer.from(JSON.stringify([version])).toString("base64url");
function decodeVersion(cursor: string): number {
  try {
    const parsed = versionSchema.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
    if (parsed.success) return parsed.data[0];
  } catch {
    // fall through
  }
  throw new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
    issues: [{ path: "cursor", code: "invalid_cursor" }],
  });
}

/** Whose side a person is on by their role today; no person is a system job. */
const sideOf = (role: Role | null | undefined): NoteAuthorKind =>
  role ? (roleKind(role) === "client" ? "client" : "staff") : "system";

type StockLine = { sku: { id: string } | null; quantity: number; reserved: number | null };
/** Each line's stock (spec 0021 AC-22), with the order's numbers read once. */
async function lineStock(tx: Tx, warehouseId: string, lines: readonly StockLine[]) {
  const needed = new Map<string, number>();
  for (const { sku, quantity } of lines) {
    if (sku) needed.set(sku.id, (needed.get(sku.id) ?? 0) + quantity);
  }
  const numbers = await readStockNumbers(tx, { warehouseId, skuIds: [...needed.keys()] });
  return ({ sku, reserved }: StockLine) =>
    sku && {
      reserved: reserved ?? 0,
      needed: needed.get(sku.id)!,
      available: numbers.get(sku.id)!.available,
    };
}

/**
 * One order for its drawer (spec 0018): the order, its notes and its history. Every query runs in the caller's
 * scope, so row level security decides which orders exist and which notes a client sees. A
 * note's text is never logged, audited or put in an error.
 */
@Injectable()
export class OrderDetailService {
  readonly #log = new Logger("OrderDetail");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(DATA_PROTECTION) private readonly dp: DataProtection,
    @Inject(UnreadableReports) private readonly reports: UnreadableReports,
  ) {}

  /**
   * `GET /orders/:id` (AC-15). An address that can't be read is marked, and the rest of the
   * order still opens (Ayaz, 26 Dec 2026).
   */
  async get(actor: RequestAuth, orderId: string): Promise<OrderDetail> {
    return this.db
      .withScope(actor.scope, async (tx) => {
        const [row] = await tx
          .select({
            order: orderColumns,
            client: {
              id: s.clients.id,
              code: s.clients.code,
              name: s.clients.name,
              shippingOnly: s.clients.shippingOnly,
            },
            store: { id: s.stores.id, name: s.stores.name, channel: s.stores.channel },
            holder: { name: s.users.name, role: s.users.role },
          })
          .from(s.orders)
          .innerJoin(s.clients, eq(s.clients.id, s.orders.clientId))
          .innerJoin(s.stores, eq(s.stores.id, s.orders.storeId))
          .leftJoin(s.users, eq(s.users.id, s.orders.heldBy))
          .where(eq(s.orders.id, orderId));
        if (!row) throw new OrderNotFoundError();
        const lines = await tx
          .select({
            id: s.orderLines.id,
            lineNo: s.orderLines.lineNo,
            title: s.orderLines.title,
            quantity: s.orderLines.quantity,
            externalSku: s.orderLines.externalSku,
            sku: {
              id: s.skus.id,
              sku: s.skus.sku,
              name: s.skus.name,
              imageUrl: s.skus.imageUrl,
              status: s.skus.status,
            },
            reserved: s.reservations.qty,
          })
          .from(s.orderLines)
          .leftJoin(s.skus, eq(s.skus.id, s.orderLines.skuId))
          .leftJoin(
            s.reservations,
            // At most one per line: `reservations_one_active_per_line`.
            and(
              eq(s.reservations.orderLineId, s.orderLines.id),
              eq(s.reservations.status, "active"),
            ),
          )
          .where(and(eq(s.orderLines.orderId, row.order.id), isNull(s.orderLines.removedAt)))
          .orderBy(asc(s.orderLines.lineNo));
        const { order, client, holder } = row;
        const { shippingOnly, ...clientOf } = client;
        const stockOf = shippingOnly ? () => null : await lineStock(tx, order.warehouseId, lines);
        const { shipTo, trouble } = tryShipTo(this.dp, order, actor.role);
        if (trouble) this.reports.report({ addresses: [trouble] });
        const actorOf = await actorsFor(tx, actor);
        const replaced =
          order.holdReason === "cancellation_requested" && audienceOf(actor.role) === "staff"
            ? await replacedHoldReason(tx, order.id)
            : null;
        return orderDetailSchema.parse({
          id: order.id,
          number: order.number,
          status: order.status,
          orderVersion: order.orderVersion,
          source: order.source,
          placedAt: order.placedAt.toISOString(),
          servicePromise: order.servicePromise,
          tags: order.tags,
          client: clientOf,
          store: row.store,
          payment: { gated: !isDirectOrderSource(order.source), paid: order.channelPaid },
          shippingOnly,
          stockState: order.stockState,
          blockers: order.readinessBlockers,
          addressProblems: order.addressProblems,
          hold:
            order.holdReason && order.heldAt
              ? {
                  reason: order.holdReason,
                  at: order.heldAt.toISOString(),
                  by: actorOf(sideOf(holder?.role), holder?.name ?? null),
                  ...(replaced && { replaced }),
                }
              : null,
          shipTo,
          lines: lines.map((line) => ({ ...line, stock: stockOf(line) })),
        });
      })
      .catch((error: unknown) => {
        throw toApiError(error);
      });
  }

  /**
   * `GET /orders/:id/history` (AC-16, AC-17), newest first. A client gets the events that
   * changed the status, every hold, so a cancellation request that took the place of another
   * reason is there, and every edit of the address or the items (spec 0028 AC-5). The filter is
   * in the query, so a page is always full.
   */
  async history(
    actor: RequestAuth,
    orderId: string,
    query: { cursor?: string | undefined; limit: number },
  ): Promise<OrderHistoryPage> {
    const audience = audienceOf(actor.role);
    const before = query.cursor === undefined ? undefined : decodeVersion(query.cursor);
    return this.db
      .withScope(actor.scope, async (tx) => {
        const [order] = await tx
          .select({ id: s.orders.id, source: s.orders.source })
          .from(s.orders)
          .where(eq(s.orders.id, orderId));
        if (!order) throw new OrderNotFoundError();
        const events = s.orderEvents;
        const rows = await tx
          .select({
            id: events.id,
            version: events.orderVersion,
            at: events.occurredAt,
            command: events.command,
            cause: events.cause,
            fromStatus: events.fromStatus,
            toStatus: events.toStatus,
            reasonCode: events.reasonCode,
            blockers: events.blockers,
            changedParts: events.changedParts,
            actorName: s.users.name,
            actorRole: s.users.role,
          })
          .from(events)
          .leftJoin(s.users, eq(s.users.id, events.actorUserId))
          .where(
            and(
              eq(events.orderId, order.id),
              before === undefined ? undefined : lt(events.orderVersion, before),
              audience === "client"
                ? sql`(${events.fromStatus} is distinct from ${events.toStatus} or ${events.command} = 'hold'
                       or cardinality(${events.changedParts}) > 0)`
                : undefined,
            ),
          )
          .orderBy(desc(events.orderVersion))
          .limit(query.limit + 1);
        const page = rows.slice(0, query.limit);
        const actorOf = await actorsFor(tx, actor);
        return orderHistoryPageSchema.parse({
          items: page.map((row) => ({
            id: row.id,
            version: row.version,
            at: row.at.toISOString(),
            toStatus: row.toStatus,
            actor: actorOf(sideOf(row.actorRole), row.actorName),
            text: describeOrderEvent({ ...row, source: order.source }, audience),
          })),
          nextCursor: rows.length > page.length ? encodeVersion(page.at(-1)!.version) : null,
        });
      })
      .catch((error: unknown) => {
        throw toApiError(error);
      });
  }

  /** `GET /orders/:id/notes` (AC-9): newest first; a client reads visible notes only. */
  async notes(
    actor: RequestAuth,
    orderId: string,
    query: { cursor?: string | undefined; limit: number },
  ): Promise<OrderNotesPage> {
    const audience = audienceOf(actor.role);
    const [at, id] = query.cursor ? decodeCursor(query.cursor) : [];
    return this.db
      .withScope(actor.scope, async (tx) => {
        const [order] = await tx
          .select({ id: s.orders.id })
          .from(s.orders)
          .where(eq(s.orders.id, orderId));
        if (!order) throw new OrderNotFoundError();
        const rows = await readOrderNotes(tx, this.dp, {
          orderId: order.id,
          audience,
          after: at && id ? { at, id } : undefined,
          limit: query.limit + 1,
        });
        const { page, nextCursor } = toPage(rows, query.limit);
        this.reports.report({
          notes: page.flatMap(({ id, unreadable }) =>
            unreadable ? [{ id, orderId: order.id, code: unreadable }] : [],
          ),
        });
        const actorOf = await actorsFor(tx, actor);
        const items = page.map((note) => toView(note, actorOf));
        const schema = audience === "client" ? orderNotesClientPageSchema : orderNotesPageSchema;
        return schema.parse({ items, nextCursor });
      })
      .catch((error: unknown) => {
        throw toApiError(error);
      });
  }

  /**
   * `POST /orders/:id/notes` (AC-5 to AC-8). Changes nothing on the order itself. Notes can't
   * be taken back, so a repeat of the same key answers with the first note.
   */
  async addNote(
    actor: RequestAuth,
    orderId: string,
    key: string,
    input: NoteCreateInput,
  ): Promise<{ note: OrderNoteView; created: boolean }> {
    if (!noteTypesFor(actor.role).includes(input.type)) throw typeNotAllowed();
    const { orgId } = actor.scope;
    const result = await this.db
      .withScope(actor.scope, async (tx) => {
        const { note, clientId, created } = await addOrderNote(tx, this.dp, {
          orderId,
          ...input,
          requestKey: key,
        });
        const schema =
          audienceOf(actor.role) === "client" ? orderNoteClientSchema : orderNoteSchema;
        const view = schema.parse(toView(note, await actorsFor(tx, actor)));
        return { note: view, clientId, created };
      })
      .catch((error: unknown) => {
        throw toApiError(error);
      });
    const { note, clientId, created } = result;
    if (created) {
      this.#log.log({ event: "order.note_added", orgId, clientId, orderId, noteId: note.id });
    }
    return { note, created };
  }
}

/** Every field; the schema of the reader's side drops the ones it may not have. */
const toView = (note: OrderNote, actorOf: Awaited<ReturnType<typeof actorsFor>>) => ({
  id: note.id,
  type: note.type,
  text: note.text,
  unreadable: note.unreadable !== null,
  holdReason: note.holdReason,
  visibleToClient: note.visibleToClient,
  author: actorOf(note.authorKind, note.authorName),
  createdAt: note.createdAt.toISOString(),
});
