import { Inject, Injectable, Logger } from "@nestjs/common";
import { type Database, resolveException, schema as s, type Tx } from "@pns/db";
import {
  type ExceptionItem,
  type ExceptionList,
  exceptionSchema,
  exceptionsSchema,
  isResolvableException,
} from "@pns/shared";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { z } from "zod";
import type { RequestAuth } from "../auth/request-auth";
import { afterCursor, exactTime, type pageQuerySchema, toPage } from "../common/cursor";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";
import { answering } from "./channel-errors";

/** What went wrong with the stores and needs a person's look (spec 0026 AC-15). */
@Injectable()
export class ExceptionsService {
  readonly #log = new Logger("Channels");

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** `GET /exceptions`: the open ones, last seen first. */
  list(
    actor: RequestAuth,
    { cursor, limit }: z.output<typeof pageQuerySchema>,
  ): Promise<ExceptionList> {
    return this.db.withScope(actor.scope, async (tx) => {
      const rows = await selectExceptions(tx)
        .where(
          and(
            isNull(s.exceptions.resolvedAt),
            afterCursor(s.exceptions.lastSeenAt, s.exceptions.id, cursor),
          ),
        )
        .orderBy(desc(s.exceptions.lastSeenAt), desc(s.exceptions.id))
        .limit(limit + 1);
      const { page, nextCursor } = toPage(rows, limit);
      return exceptionsSchema.parse({ items: page.map(toItem), nextCursor });
    });
  }

  /** `POST /exceptions/:id/resolve`: a person is done with it. Done already: the same answer. */
  async resolve(actor: RequestAuth, id: string): Promise<ExceptionItem> {
    const item = await answering(
      this.db.withScope(actor.scope, async (tx) => {
        if (!(await resolveException(tx, id, actor.userId))) return undefined;
        const [row] = await selectExceptions(tx).where(eq(s.exceptions.id, id));
        return row && toItem(row);
      }),
    );
    if (!item) throw new ApiError(404, "NOT_FOUND", "Not found");
    this.#log.log({ event: "exception.resolved", orgId: actor.scope.orgId, exceptionId: id });
    return item;
  }
}

const selectExceptions = (tx: Tx) =>
  tx
    .select({
      id: s.exceptions.id,
      at: exactTime(s.exceptions.lastSeenAt),
      row: s.exceptions,
      client: { id: s.clients.id, name: s.clients.name },
      store: {
        id: s.stores.id,
        name: s.stores.name,
        lastSyncedAt: s.stores.lastSyncedAt,
        status: s.stores.status,
      },
      order: { id: s.orders.id, number: s.orders.number },
    })
    .from(s.exceptions)
    .innerJoin(s.clients, eq(s.clients.id, s.exceptions.clientId))
    .innerJoin(s.stores, eq(s.stores.id, s.exceptions.storeId))
    .leftJoin(s.orders, eq(s.orders.id, s.exceptions.orderId))
    .$dynamic();

const toItem = ({
  row,
  client,
  store,
  order,
}: Awaited<ReturnType<typeof selectExceptions>>[number]): ExceptionItem =>
  exceptionSchema.parse({
    id: row.id,
    kind: row.kind,
    errorCode: row.details.errorCode ?? null,
    sourceRef: row.sourceRef,
    client,
    store: {
      id: store.id,
      name: store.name,
      lastSyncedAt: store.lastSyncedAt?.toISOString() ?? null,
    },
    order,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    timesSeen: row.timesSeen,
    resolvable: isResolvableException(row.kind, store.status),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  });
