import {
  checkAddress,
  groupImportRows,
  type ImportCells,
  type ImportGroup,
  type ImportMapping,
  type ImportRowError,
  isInsideArea,
  orderErrors,
  readiness,
} from "@pns/domain";
import {
  type ImportOrderInput,
  importOrderInputSchema,
  type ImportPreview,
  type ImportReason,
} from "@pns/shared";
import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "../database";
import { csvSourceId } from "../orders/index";
import { clients, orders, stores, warehouses } from "../schema";
import { ImportJobError } from "./errors";

/** Where the orders of a file go: the client's manual store, as it is now. */
export interface ImportTarget {
  orgId: string;
  clientId: string;
  storeId: string;
  clientStatus: string;
  warehouseCountry: string;
}

/** A plain read: from a scope that lists clients, a locking one returns no row. */
export async function readImportTarget(tx: Tx, clientId: string): Promise<ImportTarget> {
  const [target] = await tx
    .select({
      orgId: stores.orgId,
      clientId: stores.clientId,
      storeId: stores.id,
      clientStatus: clients.status,
      warehouseCountry: warehouses.country,
    })
    .from(stores)
    .innerJoin(clients, and(eq(clients.id, stores.clientId), eq(clients.orgId, stores.orgId)))
    .innerJoin(warehouses, eq(warehouses.id, clients.warehouseId))
    .where(and(eq(stores.clientId, clientId), eq(stores.channel, "manual")));
  if (!target) throw new ImportJobError("CLIENT_NOT_FOUND");
  return target;
}

/** The one key of a file's order, for the preview and the import (spec 0025, Value sourcing). */
const sourceIdOf = (storeId: string, reference: string) =>
  csvSourceId(storeId, { orderId: reference, content: {} });

/** What the preview says of one row. */
export interface PlannedRow {
  rowNo: number;
  orderRef: string | null;
  preview: ImportPreview;
  reasons: ImportReason[];
  /** The order that already has this reference. */
  orderId: string | null;
}

interface Product {
  id: string;
  name: string;
  active: boolean;
}

/** The client's products by the code as the file writes it; `sku` ignores letter case. */
async function readProducts(tx: Tx, clientId: string, codes: readonly string[]) {
  const { rows } = await tx.execute<{ code: string } & Record<keyof Product, unknown>>(
    sql`select w.code, k.id, k.name, k.status = 'active' as active
          from jsonb_array_elements_text(${JSON.stringify(codes)}::jsonb) w(code)
          join skus k on k.client_id = ${clientId}::uuid and k.sku = w.code::citext`,
  );
  return new Map(rows.map(({ code, ...product }) => [code, product as unknown as Product]));
}

/** The orders the store already has, by their key. */
async function readExisting(tx: Tx, storeId: string, sourceIds: readonly string[]) {
  const { rows } = await tx.execute<{ source_id: string; id: string }>(
    sql`select o.source_id, o.id
          from jsonb_array_elements_text(${JSON.stringify(sourceIds)}::jsonb) w(source_id)
          join ${orders} o on o.store_id = ${storeId}::uuid and o.source_id = w.source_id`,
  );
  return new Map(rows.map((row) => [row.source_id, row.id]));
}

/** One order of the file as `importOrder` takes it. A code no product has is a typed line. */
function toOrderInput(
  { reference, rows }: ImportGroup & { reference: string },
  storeId: string,
  products: ReadonlyMap<string, Product>,
  uploadedAt: Date,
): ImportOrderInput {
  const { country, ...address } = rows[0]!.shipTo;
  return {
    storeId,
    source: "csv",
    sourceId: sourceIdOf(storeId, reference),
    placedAt: rows.find((row) => row.placedAt)?.placedAt ?? uploadedAt,
    shipTo: {
      ...Object.fromEntries(Object.entries(address).filter(([, value]) => value !== null)),
      country: country!,
    },
    lines: rows.map((row) => {
      const product = products.get(row.sku!);
      return {
        title: row.title ?? product?.name ?? row.sku!,
        quantity: row.quantity!,
        // An archived product would stay on the line, and nobody could match it to another.
        skuId: product?.active ? product.id : undefined,
        externalSku: row.sku!,
      };
    }),
    servicePromise: rows.find((row) => row.service)?.service ?? undefined,
    tags: [...new Set(rows.flatMap((row) => row.tags))],
  };
}

/** What `importOrder` would refuse, as an error of each row it comes from. */
function refusals(input: ImportOrderInput, rowCount: number): ImportRowError[][] {
  const errors: ImportRowError[][] = Array.from({ length: rowCount }, () => []);
  const parsed = importOrderInputSchema.safeParse(input);
  for (const { path } of parsed.error?.issues ?? []) {
    const [field, line, part] = path;
    if (field === "lines" && typeof line === "number") {
      errors[line]!.push(part === "quantity" ? "QUANTITY_INVALID" : "VALUE_TOO_LONG");
      continue;
    }
    const error =
      field === "lines"
        ? "TOO_MANY_LINES"
        : field === "placedAt"
          ? "DATE_INVALID"
          : "VALUE_TOO_LONG";
    for (const own of errors) own.push(error);
  }
  return errors;
}

/** An order of the file: what `importOrder` takes, or why its rows can't be read. */
export type FileOrder = ImportGroup &
  ({ input: ImportOrderInput } | { input: null; reasons: ImportRowError[][] });

/** What a stored file is read with. */
interface FileToRead {
  rows: readonly ImportCells[];
  columns: number;
  mapping: ImportMapping;
  uploadedAt: Date;
}

/** The rows as orders. The preview and the import both read them here, so they can't differ. */
export async function readFileOrders(
  tx: Tx,
  { storeId, clientId, warehouseCountry }: ImportTarget,
  file: FileToRead,
): Promise<FileOrder[]> {
  const groups = groupImportRows(file.rows, file.mapping, {
    columns: file.columns,
    warehouseCountry,
  });
  const codes = new Set(groups.flatMap(({ rows }) => rows.flatMap((row) => row.sku ?? [])));
  const products = await readProducts(tx, clientId, [...codes]);
  const bad = (errors: ImportRowError[][]) => errors.some((own) => own.length > 0);
  return groups.map(({ reference, rows }) => {
    const unreadable = rows.map((row) => row.errors);
    if (reference === null || bad(unreadable)) {
      return { reference, rows, input: null, reasons: orderErrors(unreadable) };
    }
    const input = toOrderInput({ reference, rows }, storeId, products, file.uploadedAt);
    const refused = refusals(input, rows.length);
    if (bad(refused)) return { reference, rows, input: null, reasons: orderErrors(refused) };
    return { reference, rows, input };
  });
}

/**
 * What would happen to every row now (spec 0025 AC-4), with the checks `importOrder` makes and
 * nothing saved. Rows of one order share its outcome. Stock never counts: it is checked after
 * the import.
 */
export async function planImport(
  tx: Tx,
  target: ImportTarget,
  file: FileToRead,
): Promise<PlannedRow[]> {
  const { storeId, warehouseCountry } = target;
  const fileOrders = await readFileOrders(tx, target, file);
  const existing = await readExisting(
    tx,
    storeId,
    fileOrders.flatMap(({ input }) => input?.sourceId ?? []),
  );

  return fileOrders.flatMap((fileOrder) => {
    const { reference, rows } = fileOrder;
    // One that is too long names nothing we could look for.
    const orderRef =
      reference !== null &&
      importOrderInputSchema.shape.sourceId.safeParse(sourceIdOf(storeId, reference)).success
        ? reference
        : null;
    const planned = (
      preview: ImportPreview,
      reasons: readonly ImportReason[][],
      orderId: string | null = null,
    ): PlannedRow[] =>
      rows.map(({ rowNo }, i) => ({
        rowNo,
        orderRef,
        preview,
        reasons: reasons[i] ?? [],
        orderId,
      }));
    if (fileOrder.input === null) return planned("error", fileOrder.reasons);
    const { input } = fileOrder;
    const orderId = existing.get(input.sourceId);
    if (orderId) return planned("already_imported", [], orderId);

    const { shipTo } = rows[0]!;
    const { blockers } = readiness(
      {
        source: "csv",
        channelPaid: false,
        channelHold: false,
        insideArea: isInsideArea(shipTo.country!, warehouseCountry),
        addressComplete: checkAddress(shipTo, warehouseCountry).length === 0,
        allLinesMapped: input.lines.every((line) => line.skuId !== undefined),
        clientActive: target.clientStatus === "active",
        shippingOnly: true,
        stockState: "reserved",
      },
      "NEW",
    );
    return planned(
      blockers.length === 0 ? "ready" : "will_wait",
      rows.map(() => blockers),
    );
  });
}
