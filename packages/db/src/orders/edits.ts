import {
  checkAddress,
  EARLY_ORDER_STATUSES,
  isDirectOrderSource,
  type NormalizedShipTo,
  normalizeShipTo,
  type OrderStatus,
  type RawShipTo,
} from "@pns/domain";
import {
  type OrderLinesInput,
  orderLinesInputSchema,
  type SourceLine,
  sourceLinesSchema,
} from "@pns/shared";
import { and, eq, inArray, max, sql } from "drizzle-orm";
import type { z } from "zod";
import { recordAudit } from "../audit";
import type { Tx } from "../database";
import { type DataProtection, DataProtectionError } from "../protection";
import { orderLines, orders, skus } from "../schema";
import { decryptShipTo, encryptShipTo } from "../ship-to";
import type { OrderRow } from "./create";
import { OrderCommandInputError, OrderEditRefusedError, type OrderEditRefusal } from "./errors";
import { liveLinesOf, readCountries } from "./facts";
import { type FactChange, writeOrderFact } from "./write-fact";

/** Where a typed line waits for its product. In any other status every line has one. */
const MATCHABLE: readonly OrderStatus[] = ["NEW", "ON_HOLD"];

const EDITABLE: readonly OrderStatus[] = EARLY_ORDER_STATUSES;
/** Why an order in these statuses can't be edited; in any other it is simply over. */
const LOCKED: Partial<Record<OrderStatus, OrderEditRefusal>> = {
  PROCESSING: "ORDER_IN_PROCESS",
  SHIPPED: "ORDER_HAS_ACTIVE_LABEL",
  PARTIALLY_SHIPPED: "ORDER_HAS_ACTIVE_LABEL",
};

/** The address and the items may change until the order is in work (spec 0028 AC-1). */
function refuseUnlessEditable({ status }: OrderRow): void {
  if (EDITABLE.includes(status)) return;
  throw new OrderEditRefusedError(LOCKED[status] ?? "ORDER_NOT_EDITABLE");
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

/** The fields of an address by the names the audit log uses. */
const ADDRESS_FIELDS = {
  name: "name",
  company: "company",
  address1: "address1",
  address2: "address2",
  city: "city",
  region: "region",
  postalCode: "postal_code",
  country: "country",
  email: "email",
  phone: "phone",
} as const satisfies Record<keyof NormalizedShipTo, string>;

/** The names of the fields that differ from what is stored. All of them when that can't be read. */
function changedAddressFields(dp: DataProtection, order: OrderRow, next: NormalizedShipTo) {
  const fields = Object.keys(ADDRESS_FIELDS) as (keyof NormalizedShipTo)[];
  const names = (changed: typeof fields) => changed.map((field) => ADDRESS_FIELDS[field]);
  try {
    const stored = decryptShipTo(dp, { orgId: order.orgId, orderId: order.id }, order);
    return names(fields.filter((field) => stored[field] !== next[field]));
  } catch (error) {
    if (error instanceof DataProtectionError) return names(fields);
    throw error;
  }
}

/**
 * Replaces the whole ship to address of an order by a complete one, in the country of its
 * warehouse, and checks the order again (specs 0019 and 0028 AC-2), in the caller's
 * transaction. For every source: `channel_address_hash` stays, so a later change of the address
 * in the store still wins (spec 0026). A field left out is stored as none. The earlier address
 * is kept nowhere. The address that is stored already writes nothing, and so does a repeated
 * key. The caller checks `orders.edit`.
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
    async (locked): Promise<FactChange> => {
      refuseUnlessEditable(locked);
      const { warehouse: country } = await readCountries(tx, locked.id);
      const shipTo = normalizeShipTo({ ...input.shipTo, country });
      const problems = checkAddress(shipTo, country);
      if (problems.length > 0) throw new OrderEditRefusedError("ADDRESS_INCOMPLETE", problems);
      const changedFields = changedAddressFields(dp, locked, shipTo);
      // An address that was never checked is done with once it has been.
      if (changedFields.length === 0 && locked.addressProblems.length === 0) {
        return { changedParts: [] };
      }
      const owner = { orgId: locked.orgId, orderId: locked.id };
      await tx
        .update(orders)
        .set({ ...encryptShipTo(dp, owner, { ...shipTo, country }), addressProblems: [] })
        .where(eq(orders.id, locked.id));
      await recordAudit(tx, { ...audited(locked), action: "order.address_changed", changedFields });
      return { changedParts: ["address"] };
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
      if (!MATCHABLE.includes(locked.status)) {
        throw new OrderEditRefusedError("ORDER_NOT_EDITABLE");
      }
      const lines = await tx
        .select({ id: orderLines.id, skuId: orderLines.skuId })
        .from(orderLines)
        .where(liveLinesOf(locked.id));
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

type StoredLine = Pick<
  typeof orderLines.$inferSelect,
  "id" | "sourceLineId" | "skuId" | "quantity"
>;
/** A line the order has and keeps; without a quantity it keeps that too. */
interface KeptLine {
  id: string;
  quantity?: number | undefined;
}
interface NewLine extends Omit<SourceLine, "sourceLineId" | "title"> {
  sourceLineId?: string;
  /** Left out for a person's line, which is named after its product. */
  title?: string;
}
/** Every line the order is to have. A line of it that is not kept is taken off. */
interface WantedLines {
  kept: KeptLine[];
  added: NewLine[];
}

/** A person's list names the lines it keeps by their id. */
function wantedByPerson(lines: OrderLinesInput["lines"], stored: readonly StoredLine[]) {
  const wanted: WantedLines = { kept: [], added: [] };
  for (const { id, skuId, quantity } of lines) {
    if (id !== undefined) {
      if (!stored.some((line) => line.id === id)) throw new OrderEditRefusedError("LINE_NOT_FOUND");
      wanted.kept.push({ id, quantity });
    } else if (skuId !== undefined && quantity !== undefined) {
      wanted.added.push({ skuId, quantity });
    }
  }
  return wanted;
}

/** A store's list names every line by the store's own id for it. */
function wantedByStore(lines: readonly SourceLine[], stored: readonly StoredLine[]) {
  const wanted: WantedLines = { kept: [], added: [] };
  for (const line of lines) {
    const known = stored.find((l) => l.sourceLineId === line.sourceLineId);
    if (known) wanted.kept.push({ id: known.id, quantity: line.quantity });
    else wanted.added.push(line);
  }
  return wanted;
}

/** The products of the new lines, all of the order's client. */
async function readNewProducts(tx: Tx, clientId: string, added: readonly NewLine[]) {
  const ids = [...new Set(added.flatMap(({ skuId }) => skuId ?? []))];
  const rows =
    ids.length === 0
      ? []
      : await tx
          .select({ id: skus.id, name: skus.name, status: skus.status })
          .from(skus)
          .where(and(inArray(skus.id, ids), eq(skus.clientId, clientId)));
  if (rows.length < ids.length) throw new OrderEditRefusedError("SKU_NOT_FOUND");
  return new Map(rows.map((row) => [row.id, row]));
}

/**
 * What a person may add: active products, none of them on the order already or added twice. Two
 * kept lines may hold one product, for a file may bring an order like that: it can still be
 * saved, and only a save that would make a new pair is refused.
 */
function checkPersonsProducts(
  { kept, added }: WantedLines,
  stored: readonly StoredLine[],
  products: Awaited<ReturnType<typeof readNewProducts>>,
) {
  if ([...products.values()].some(({ status }) => status !== "active")) {
    throw new OrderEditRefusedError("SKU_NOT_ACTIVE");
  }
  const keptIds = new Set(kept.map(({ id }) => id));
  const taken = new Set(stored.flatMap(({ id, skuId }) => (keptIds.has(id) ? [skuId] : [])));
  for (const { skuId } of added) {
    if (skuId === undefined) continue;
    if (taken.has(skuId)) throw new OrderEditRefusedError("SKU_ON_ORDER");
    taken.add(skuId);
  }
}

/** Writes the difference to the order's lines, and says how much of it there was. */
async function saveLines(
  tx: Tx,
  order: OrderRow,
  stored: readonly StoredLine[],
  { kept, added }: WantedLines,
  products: Awaited<ReturnType<typeof readNewProducts>>,
) {
  const keep = new Map(kept.map(({ id, quantity }) => [id, quantity]));
  const removed = stored.filter(({ id }) => !keep.has(id));
  const resized = stored.flatMap(({ id, quantity }) => {
    const next = keep.get(id) ?? quantity;
    return next === quantity ? [] : [{ id, quantity: next }];
  });
  // Taken off first, so a line may come back under the store's id for it.
  if (removed.length > 0) {
    await tx
      .update(orderLines)
      .set({ removedAt: sql`clock_timestamp()` })
      .where(
        inArray(
          orderLines.id,
          removed.map(({ id }) => id),
        ),
      );
  }
  for (const { id, quantity } of resized) {
    await tx.update(orderLines).set({ quantity }).where(eq(orderLines.id, id));
  }
  if (added.length > 0) {
    // Removed lines count: a line number is never used twice.
    const [last] = await tx
      .select({ lineNo: max(orderLines.lineNo) })
      .from(orderLines)
      .where(eq(orderLines.orderId, order.id));
    await tx.insert(orderLines).values(
      added.map(({ skuId, title, quantity, ...source }, i) => ({
        orgId: order.orgId,
        clientId: order.clientId,
        orderId: order.id,
        lineNo: (last?.lineNo ?? 0) + i + 1,
        title: title ?? products.get(skuId!)!.name,
        quantity,
        skuId: skuId ?? null,
        externalSku: source.externalSku ?? null,
        externalVariantId: source.externalVariantId ?? null,
        sourceLineId: source.sourceLineId ?? null,
      })),
    );
  }
  return { added: added.length, removed: removed.length, quantityChanged: resized.length };
}

const personLinesSchema = orderLinesInputSchema.shape.lines;
/**
 * The list as its schema has it, whoever calls: the route checked a person's before, and what a
 * store holds never reached one. An order is never left without a line.
 */
function parseLines<T>(schema: z.ZodType<T>, lines: unknown): T {
  const parsed = schema.safeParse(lines);
  if (parsed.success) return parsed.data;
  const paths = parsed.error.issues.map((issue) => ["lines", ...issue.path].join("."));
  throw new OrderCommandInputError([...new Set(paths)]);
}

/**
 * The one writer of the lines of an order that exists (spec 0028 AC-3, AC-8), in the caller's
 * transaction. It takes the full list the order is to have, writes the difference, and checks
 * the order again; when a product or a quantity differs its stock is asked for again. A line
 * that goes is marked, never deleted, and a line that stays keeps its product.
 *
 * `lines` is a person's list, for an order entered by hand or from a file: with the version they
 * saw and their key. A repeated key writes nothing. The caller checks `orders.edit`.
 *
 * `sourceLines` is what a sales channel's order holds now, from its sync: the only way such an
 * order's lines change. It needs no version, may name lines without a product, and knows its
 * lines by `sourceLineId`; of a line it knows only the quantity is taken, because products are
 * the business of the store's mapping. The caller finds the product of a new line and writes
 * its own note. The list that is there already writes nothing.
 *
 * @public `sourceLines` is for spec 0026 PR 2.
 */
export async function changeOrderLines(
  tx: Tx,
  input:
    | (EditInput & { lines: OrderLinesInput["lines"] })
    | { orderId: string; sourceLines: readonly SourceLine[] },
): Promise<{ order: OrderRow; repeated: boolean }> {
  const person =
    "lines" in input ? { ...input, lines: parseLines(personLinesSchema, input.lines) } : null;
  const source = "sourceLines" in input ? parseLines(sourceLinesSchema, input.sourceLines) : [];
  const { order, repeated } = await writeOrderFact(
    tx,
    input.orderId,
    async (locked): Promise<FactChange> => {
      refuseUnlessEditable(locked);
      if (isDirectOrderSource(locked.source) !== (person !== null)) {
        if (person) throw new OrderEditRefusedError("ITEMS_CHANGE_IN_STORE");
        throw new Error("an order without a sales channel has no source lines to take");
      }
      const stored = await tx
        .select({
          id: orderLines.id,
          sourceLineId: orderLines.sourceLineId,
          skuId: orderLines.skuId,
          quantity: orderLines.quantity,
        })
        .from(orderLines)
        .where(liveLinesOf(locked.id));
      const wanted = person ? wantedByPerson(person.lines, stored) : wantedByStore(source, stored);
      const products = await readNewProducts(tx, locked.clientId, wanted.added);
      if (person) checkPersonsProducts(wanted, stored, products);
      const details = await saveLines(tx, locked, stored, wanted, products);
      if (Object.values(details).every((count) => count === 0)) return { changedParts: [] };
      await recordAudit(tx, {
        ...audited(locked),
        action: "order.lines_changed",
        changedFields: details.quantityChanged > 0 ? ["quantity"] : [],
        details,
      });
      return { changedParts: ["lines"] };
    },
    { cause: "edited" },
    person
      ? {
          expectedVersion: person.expectedVersion,
          requestKey: `edit:lines:${person.requestKey}`,
        }
      : {},
  );
  return { order, repeated };
}
