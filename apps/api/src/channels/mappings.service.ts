import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  ChannelRefusedError,
  type Database,
  schema as s,
  setMapping,
  startProductsRun,
  type Tx,
} from "@pns/db";
import { EARLY_ORDER_STATUSES } from "@pns/domain";
import {
  type StoreMapping,
  storeMappingSchema,
  storeMappingsQuerySchema,
  storeMappingsSchema,
} from "@pns/shared";
import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { RequestAuth } from "../auth/request-auth";
import { ApiError } from "../common/errors";
import { DATABASE } from "../infra.module";
import { answering } from "./channel-errors";

/** Whether an order waits for the last row of a page, and that row's id. */
const cursorSchema = z.tuple([z.boolean(), z.uuid()]);

function decodeCursor(cursor: string): [boolean, string] {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
  } catch {
    throw new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
      issues: [{ path: "cursor", code: "invalid_cursor" }],
    });
  }
}

/** The matching of a store's variants to products (spec 0022 AC-12, AC-13). */
@Injectable()
export class MappingsService {
  readonly #log = new Logger("Channels");

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** `GET .../mappings`: those an open order waits for first, then by title. */
  list(
    actor: RequestAuth,
    clientId: string,
    storeId: string,
    query: z.output<typeof storeMappingsQuerySchema>,
  ): Promise<z.infer<typeof storeMappingsSchema>> {
    return answering(
      this.db.withScope(actor.scope, async (tx) => {
        await requireStore(tx, clientId, storeId);
        const { rows, needed } = selectMappings(tx, storeId);
        const waits = sql<boolean>`${needed} > 0`;
        let after: SQL | undefined;
        if (query.cursor !== undefined) {
          const [waiting, id] = decodeCursor(query.cursor);
          const place = sql`(${s.skuMappings.title}, ${s.skuMappings.id}) > (
            (select m.title from ${s.skuMappings} m where m.id = ${id}::uuid), ${id}::uuid)`;
          after = waiting
            ? sql`(not (${waits}) or (${waits} and ${place}))`
            : sql`(not (${waits}) and ${place})`;
        }
        const found = await rows
          .where(
            and(
              eq(s.skuMappings.storeId, storeId),
              query.state === "unmatched" ? isNull(s.skuMappings.skuId) : undefined,
              after,
            ),
          )
          .orderBy(desc(waits), asc(s.skuMappings.title), asc(s.skuMappings.id))
          .limit(query.limit + 1);
        const items = found.slice(0, query.limit).map(toMapping);
        const last = items.at(-1);
        const [run] = await tx
          .select({
            status: s.syncRuns.status,
            startedAt: s.syncRuns.startedAt,
            finishedAt: s.syncRuns.finishedAt,
            seen: s.syncRuns.seen,
            errorCode: s.syncRuns.errorCode,
          })
          .from(s.syncRuns)
          .where(and(eq(s.syncRuns.storeId, storeId), eq(s.syncRuns.kind, "products")))
          .orderBy(desc(s.syncRuns.startedAt))
          .limit(1);
        return storeMappingsSchema.parse({
          items,
          nextCursor:
            found.length > query.limit && last
              ? Buffer.from(JSON.stringify([last.neededByOrders > 0, last.id])).toString(
                  "base64url",
                )
              : null,
          lastRead: run
            ? {
                ...run,
                startedAt: run.startedAt.toISOString(),
                finishedAt: run.finishedAt?.toISOString() ?? null,
              }
            : null,
        });
      }),
    );
  }

  /** `POST .../mappings/refresh`: the job reads the store. */
  async refresh(actor: RequestAuth, clientId: string, storeId: string): Promise<void> {
    const ref = { orgId: actor.scope.orgId, clientId, storeId };
    const runId = await answering(
      this.db.withScope(actor.scope, async (tx) => {
        await requireStore(tx, clientId, storeId);
        return startProductsRun(tx, ref, actor.userId);
      }),
    );
    this.#log.log({ event: "store.products_requested", ...ref, runId });
  }

  /** `PUT .../mappings/:mappingId`: a match or an unmatch, and the mapping as it is now. */
  async set(
    actor: RequestAuth,
    input: { clientId: string; storeId: string; mappingId: string; skuId: string | null },
  ): Promise<StoreMapping> {
    const { clientId, storeId, mappingId, skuId } = input;
    const ref = { orgId: actor.scope.orgId, clientId, storeId };
    const { mapping, changed } = await answering(
      this.db.withScope(actor.scope, async (tx) => {
        const changed = await setMapping(tx, ref, { mappingId, skuId, userId: actor.userId });
        const [row] = await selectMappings(tx, storeId).rows.where(eq(s.skuMappings.id, mappingId));
        return { mapping: toMapping(row!), changed };
      }),
    );
    if (changed) {
      const event = skuId === null ? "sku_mapping.unmatched" : "sku_mapping.matched";
      this.#log.log({ event, ...ref, mappingId });
    }
    return mapping;
  }
}

/** Outside the caller's scope, or another client's: there is no such store. */
async function requireStore(tx: Tx, clientId: string, storeId: string): Promise<void> {
  const count = await tx.$count(
    s.stores,
    and(eq(s.stores.id, storeId), eq(s.stores.clientId, clientId)),
  );
  if (count === 0) throw new ChannelRefusedError("STORE_NOT_FOUND");
}

function selectMappings(tx: Tx, storeId: string) {
  const open = tx
    .select({
      variantId: s.orderLines.externalVariantId,
      count: sql<number>`count(distinct ${s.orders.id})`.as("needed_by"),
    })
    .from(s.orderLines)
    .innerJoin(s.orders, eq(s.orders.id, s.orderLines.orderId))
    .where(
      and(
        eq(s.orders.storeId, storeId),
        inArray(s.orders.status, [...EARLY_ORDER_STATUSES]),
        isNull(s.orderLines.skuId),
        isNull(s.orderLines.removedAt),
        sql`${s.orderLines.externalVariantId} is not null`,
      ),
    )
    .groupBy(s.orderLines.externalVariantId)
    .as("open_lines");
  const needed = sql<number>`coalesce(${open.count}, 0)`;
  const rows = tx
    .select({
      id: s.skuMappings.id,
      title: s.skuMappings.title,
      externalSku: s.skuMappings.externalSku,
      imageUrl: s.skuMappings.imageUrl,
      neededByOrders: needed.mapWith(Number),
      matchedBy: s.skuMappings.matchedBy,
      product: {
        id: s.skus.id,
        sku: s.skus.sku,
        name: s.skus.name,
        status: s.skus.status,
      },
    })
    .from(s.skuMappings)
    .leftJoin(s.skus, eq(s.skus.id, s.skuMappings.skuId))
    .leftJoin(open, eq(open.variantId, s.skuMappings.externalVariantId))
    .$dynamic();
  return { rows, needed };
}

type MappingRow = Awaited<ReturnType<typeof selectMappings>["rows"]>[number];

const toMapping = ({ matchedBy, ...row }: MappingRow): StoreMapping =>
  storeMappingSchema.parse({ ...row, matchedByHand: matchedBy !== null });
