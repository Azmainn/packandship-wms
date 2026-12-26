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
  schema as s,
  type Tx,
} from "@pns/db";
import { noteTypesFor, type Role, roleKind } from "@pns/domain";
import {
  type NoteCreateInput,
  type OrderActor,
  orderNoteClientSchema,
  orderNoteSchema,
  orderNotesClientPageSchema,
  type OrderNotesPage,
  orderNotesPageSchema,
  type OrderNoteView,
} from "@pns/shared";
import { eq } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { decodeCursor, toPage } from "../common/cursor";
import { ApiError } from "../common/errors";
import { DATA_PROTECTION, DATABASE } from "../infra.module";
import { reportToSentry } from "../observability/sentry";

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

const audienceOf = (role: Role) => (roleKind(role) === "client" ? "client" : "staff");

/**
 * Names the people of an order for one reader (spec 0018 AC-18): a client never gets a staff
 * member's name, only the organization's. Reads that name once, when it is needed.
 */
async function actorsFor(tx: Tx, reader: RequestAuth) {
  let organization: string | null = null;
  if (audienceOf(reader.role) === "client") {
    const [org] = await tx
      .select({ name: s.organizations.name })
      .from(s.organizations)
      .where(eq(s.organizations.id, reader.scope.orgId));
    if (!org) throw new Error("the caller's organization is not readable");
    organization = org.name;
  }
  return (kind: OrderNote["authorKind"], name: string | null): OrderActor => {
    if (kind === "system") return { kind, name: null };
    if (kind === "staff" && organization !== null) {
      return { kind: "organization", name: organization };
    }
    return { kind, name };
  };
}

/**
 * One order for its drawer (spec 0018): so far its notes. Every query runs in the caller's
 * scope, so row level security decides which orders exist and which notes a client sees. A
 * note's text is never logged, audited or put in an error.
 */
@Injectable()
export class OrderDetailService {
  readonly #log = new Logger("OrderDetail");
  /** Notes already sent to Sentry by this process. */
  readonly #reported = new Set<string>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(DATA_PROTECTION) private readonly dp: DataProtection,
  ) {}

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
        this.#reportUnreadable(order.id, page);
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

  /**
   * One log line for each note that did not decrypt (AC-10), with ids only. Sentry hears of a
   * note once per process: after a lost key every open drawer would send it again.
   */
  #reportUnreadable(orderId: string, notes: readonly OrderNote[]) {
    for (const { id: noteId } of notes.filter((note) => note.unreadable)) {
      this.#log.error({ event: "order.note_unreadable", noteId, orderId });
      if (this.#reported.has(noteId)) continue;
      if (this.#reported.size >= 10_000) this.#reported.clear();
      this.#reported.add(noteId);
      reportToSentry("order note unreadable", { noteId, orderId });
    }
  }
}

/** Every field; the schema of the reader's side drops the ones it may not have. */
const toView = (note: OrderNote, actorOf: Awaited<ReturnType<typeof actorsFor>>) => ({
  id: note.id,
  type: note.type,
  text: note.text,
  unreadable: note.unreadable,
  holdReason: note.holdReason,
  visibleToClient: note.visibleToClient,
  author: actorOf(note.authorKind, note.authorName),
  createdAt: note.createdAt.toISOString(),
});
