import {
  STOCK_KIND_RULES,
  type StockPostInput,
  type StockPostLine,
  stockPostSchema,
} from "@pns/domain";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { emitEvent } from "../audit";
import type { Tx } from "../database";
import { clients, locations, stockBalances, stockMovements } from "../schema";
import {
  InsufficientStockError,
  StockInputError,
  type StockLineRef,
  StockRefusedError,
  StockRequestKeyConflictError,
} from "./errors";
import { lockSkusForStock } from "./reads";

export type StockMovementRow = typeof stockMovements.$inferSelect;

/** The `scan_id` of a request a browser sent: its key behind the prefix `request:`. */
export const requestScanId = (key: string): string => `request:${key.toLowerCase()}`;

/** A map key for one product at one location. */
const place = (skuId: string, locationId: string) => `${skuId}|${locationId}`;

/** The stored rows are exactly what this input would write. */
const isSamePost = (
  stored: readonly StockMovementRow[],
  clientId: string,
  lines: StockPostLine[],
) =>
  stored.length === lines.length &&
  lines.every((line, i) => {
    const row = stored[i]!;
    return (
      row.lineNo === i + 1 &&
      row.clientId === clientId &&
      row.skuId === line.skuId &&
      row.type === line.type &&
      row.fromLocationId === (line.fromLocationId ?? null) &&
      row.toLocationId === (line.toLocationId ?? null) &&
      row.qty === line.quantity &&
      row.reasonCode === (line.reasonCode ?? null) &&
      row.note === (line.note ?? null)
    );
  });

/** Refuses a client that is gone, or that a kind among the lines refuses. */
async function checkClient(tx: Tx, clientId: string, lines: readonly StockPostLine[]) {
  // A plain read: from a scope that lists clients, a locking one returns no row.
  const [client] = await tx
    .select({
      status: clients.status,
      archivedAt: clients.archivedAt,
      shippingOnly: clients.shippingOnly,
      warehouseId: clients.warehouseId,
    })
    .from(clients)
    .where(eq(clients.id, clientId));
  if (!client) throw new StockRefusedError("CLIENT_NOT_FOUND");
  const rules = lines.map((line) => STOCK_KIND_RULES[line.type]);
  const archived = client.status === "archived" || client.archivedAt !== null;
  if (archived && rules.some((r) => r.archivedClient)) {
    throw new StockRefusedError("CLIENT_ARCHIVED");
  }
  if (client.shippingOnly && rules.some((r) => r.shippingOnlyClient)) {
    throw new StockRefusedError("CLIENT_SHIPPING_ONLY");
  }
  return client;
}

/**
 * Walks the lines in their order against what is stored and what earlier lines of this post
 * do, so two removals of one product are added up. Needs the product locks. Returns the on
 * hand before each line, for a refusal the database may still give.
 */
async function checkLines(tx: Tx, lines: readonly StockPostLine[]): Promise<number[]> {
  const skuIds = [...new Set(lines.map((l) => l.skuId))];
  const balances = await tx
    .select({
      skuId: stockBalances.skuId,
      locationId: stockBalances.locationId,
      onHand: stockBalances.onHand,
    })
    .from(stockBalances)
    .where(inArray(stockBalances.skuId, skuIds));
  const onHand = new Map(balances.map((b) => [place(b.skuId, b.locationId), b.onHand]));

  // Where an opening goes, and whether anything moved there before.
  const moved = new Set<string>();
  const openings = lines.filter((l) => l.type === "opening");
  if (openings.length > 0) {
    const at = [...new Set(openings.map((l) => l.toLocationId!))];
    const rows = await tx
      .selectDistinct({
        skuId: stockMovements.skuId,
        from: stockMovements.fromLocationId,
        to: stockMovements.toLocationId,
      })
      .from(stockMovements)
      .where(
        and(
          inArray(stockMovements.skuId, skuIds),
          or(inArray(stockMovements.fromLocationId, at), inArray(stockMovements.toLocationId, at)),
        ),
      );
    for (const row of rows) {
      if (row.from) moved.add(place(row.skuId, row.from));
      if (row.to) moved.add(place(row.skuId, row.to));
    }
  }

  return lines.map((line, index) => {
    const { skuId, fromLocationId: from, toLocationId: to, quantity } = line;
    if (line.type === "opening" && moved.has(place(skuId, to!))) {
      throw new StockRefusedError("OPENING_ALREADY_POSTED", { index, skuId });
    }
    const before = onHand.get(place(skuId, (from ?? to)!)) ?? 0;
    if (from) {
      if (before < quantity) throw new InsufficientStockError({ index, skuId }, before);
      onHand.set(place(skuId, from), before - quantity);
      moved.add(place(skuId, from));
    }
    if (to) {
      onHand.set(place(skuId, to), (onHand.get(place(skuId, to)) ?? 0) + quantity);
      moved.add(place(skuId, to));
    }
    return before;
  });
}

/**
 * The refusal behind a failed insert, or the error as it is. Told apart by the constraint's
 * name: several rules share one SQLSTATE.
 *
 * Under the product locks only the key conflict can happen. The two branches before it are a
 * second guard for a caller that found a way around the locks: no test in the suite reaches
 * them, and the line they name is the first that could have broken the rule.
 *
 * Known and passed on as it is: `22003`, a balance past the integer range (2,147,483,647
 * units, more than 2,000 additions of the largest quantity). Nothing is written.
 */
function refusalOf(error: unknown, lines: readonly StockPostLine[], before: number[]): unknown {
  const pg = (error as { cause?: { code?: string; constraint?: string } } | null)?.cause;
  const first = (test: (line: StockPostLine) => boolean): StockLineRef => {
    const index = Math.max(0, lines.findIndex(test));
    return { index, skuId: lines[index]!.skuId };
  };
  if (pg?.code === "PS001" || pg?.constraint === "stock_balances_on_hand_check") {
    const line = first((l) => l.fromLocationId !== undefined);
    return new InsufficientStockError(line, before[line.index]!);
  }
  if (pg?.constraint === "stock_movements_one_opening_key") {
    return new StockRefusedError(
      "OPENING_ALREADY_POSTED",
      first((l) => l.type === "opening"),
    );
  }
  if (pg?.constraint === "stock_movements_scan_key") return new StockRequestKeyConflictError();
  return error;
}

/**
 * The only way stock changes (spec 0017, CLAUDE.md rule 1), and the only code that inserts
 * into `stock_movements`. A post is a list of movements of one client, all or nothing.
 *
 * What is not visible here: a database trigger applies each inserted movement to
 * `stock_balances` in the same transaction. The app login cannot write a balance.
 *
 * - `scanId` is the key of the request or scan. The same key with the same content returns
 *   the stored rows and writes nothing; with other content it throws
 *   `StockRequestKeyConflictError`.
 * - Everything runs in a savepoint: a caller may catch a refusal and commit other work, and
 *   nothing of the post is kept.
 * - It needs a scoped transaction (`withScope`). The migrator's has no org, so there the key
 *   lock holds nothing and a true repeat is answered as a conflict.
 * - A caller that also locks an order locks it before this call (`lockSkusForStock`).
 * - One post takes its product locks in one order; two posts in one transaction do not. A
 *   transaction that posts more than once first calls `lockSkusForStock` once, with every
 *   product of all its posts, or two of them can deadlock. Each post has its own key.
 * - The caller checks the permission and writes the audit row; row level security limits the
 *   products. The org and the actor come from the transaction, never from the input.
 */
export async function postStock(
  tx: Tx,
  raw: StockPostInput,
): Promise<{ repeated: boolean; movements: StockMovementRow[] }> {
  const parsed = stockPostSchema.safeParse(raw);
  if (!parsed.success) {
    // An input that is no object at all has an empty path.
    const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "input");
    throw new StockInputError([...new Set(fields)]);
  }
  const { clientId, scanId, lines } = parsed.data;

  return tx.transaction(async (sp) => {
    // Two requests with one key run one after the other; the second finds the first's rows.
    await sp.execute(
      sql`select pg_advisory_xact_lock(hashtextextended('stock|' || app.org_id()::text || '|' || ${scanId}, 0))`,
    );
    const stored = await sp
      .select()
      .from(stockMovements)
      .where(and(eq(stockMovements.orgId, sql`app.org_id()`), eq(stockMovements.scanId, scanId)))
      .orderBy(asc(stockMovements.lineNo));
    if (stored.length > 0) {
      if (!isSamePost(stored, clientId, lines)) throw new StockRequestKeyConflictError();
      return { repeated: true, movements: stored };
    }

    const products = new Map(
      (await lockSkusForStock(sp, [...new Set(lines.map((l) => l.skuId))])).map((p) => [p.id, p]),
    );
    lines.forEach(({ skuId, type }, index) => {
      const product = products.get(skuId);
      if (product?.clientId !== clientId) {
        throw new StockRefusedError("SKU_NOT_FOUND", { index, skuId });
      }
      const archived = product.status === "archived" || product.archivedAt !== null;
      if (archived && STOCK_KIND_RULES[type].archivedSku) {
        throw new StockRefusedError("SKU_ARCHIVED", { index, skuId });
      }
    });
    const { warehouseId } = await checkClient(sp, clientId, lines);
    await checkLocations(sp, warehouseId, lines);
    const before = await checkLines(sp, lines);

    // One clock time per post, read under the locks: a product's history is in lock order.
    // As text, because a JavaScript date would lose the microseconds.
    const { rows } = await sp.execute<{ at: string }>(sql`select clock_timestamp()::text as at`);
    const at = rows[0]!.at;
    const movements = await sp
      .insert(stockMovements)
      .values(
        lines
          .map((line, i) => ({
            orgId: products.get(line.skuId)!.orgId,
            clientId,
            skuId: line.skuId,
            type: line.type,
            fromLocationId: line.fromLocationId ?? null,
            toLocationId: line.toLocationId ?? null,
            qty: line.quantity,
            reasonCode: line.reasonCode ?? null,
            note: line.note ?? null,
            scanId,
            lineNo: i + 1,
            actorUserId: sql`app.user_id()`,
            createdAt: sql`${at}::timestamptz`,
          }))
          // The trigger locks the balances in this order, the same for every post.
          .sort((a, b) => (a.skuId === b.skuId ? a.lineNo - b.lineNo : a.skuId < b.skuId ? -1 : 1)),
      )
      .returning()
      .catch((error: unknown) => {
        throw refusalOf(error, lines, before);
      });

    // The insert's foreign key waited for any command that held the client row FOR UPDATE, so
    // against those this read is final: a client archived or switched meanwhile refuses the
    // post after all (AC-18). It does not wait for a plain UPDATE of the client, so every
    // change of a client's status or mode must take that lock first (`lockClient` in the API).
    await checkClient(sp, clientId, lines);

    for (const skuId of products.keys()) {
      const { orgId } = products.get(skuId)!;
      await emitEvent(sp, { type: "stock.changed", orgId, clientId, payload: { skuId } });
    }
    return { repeated: false, movements: movements.sort((a, b) => a.lineNo - b.lineNo) };
  });
}

/** Every location a line names must be one of the client's warehouse. */
async function checkLocations(tx: Tx, warehouseId: string, lines: readonly StockPostLine[]) {
  const sides = (line: StockPostLine) =>
    [line.fromLocationId, line.toLocationId].filter((id) => id !== undefined);
  const rows = await tx
    .select({ id: locations.id })
    .from(locations)
    .where(
      and(
        inArray(locations.id, [...new Set(lines.flatMap(sides))]),
        eq(locations.warehouseId, warehouseId),
      ),
    );
  const found = new Set(rows.map((r) => r.id));
  lines.forEach((line, index) => {
    if (sides(line).some((id) => !found.has(id))) {
      throw new StockRefusedError("LOCATION_NOT_FOUND", { index, skuId: line.skuId });
    }
  });
}
