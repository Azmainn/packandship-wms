import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type Database,
  type DataProtection,
  DataProtectionError,
  decryptShipTo,
  ImportInputError,
  importOrder,
  ImportRefusedError,
  manualSourceId,
  schema as s,
  type Tx,
} from "@pns/db";
import {
  type AddressProblem,
  checkAddress,
  maskShipTo,
  normalizeShipTo,
  type ReadinessBlocker,
  type Role,
  visibilityFor,
} from "@pns/domain";
import {
  type ManualOrderInput,
  type OrderCreateResult,
  orderCreateResultSchema,
  type OrderList,
  type OrderListItem,
  orderListSchema,
  type OrderTab,
} from "@pns/shared";
import { and, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { afterCursor, exactTime, toPage } from "../common/cursor";
import { ApiError } from "../common/errors";
import { DATA_PROTECTION, DATABASE } from "../infra.module";
import { reportToSentry } from "../observability/sentry";

/** Manual orders ship inside the US only, so nobody is asked (spec 0016 AC-3). */
const COUNTRY = "US";

const clientNotFound = () => new ApiError(404, "NOT_FOUND", "Client not found");
const clientArchived = () => new ApiError(409, "CLIENT_ARCHIVED", "This client is archived");
/** The same answer as `parseInput`, for a rule only the database can check. Paths only. */
const invalid = (paths: readonly string[]) =>
  new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
    issues: paths.map((path) => ({ path, code: "custom" })),
  });
const incomplete = (addressProblems: AddressProblem[], unmatchedLines: number[]) =>
  new ApiError(422, "ORDER_INCOMPLETE", "This order can't ship yet", {
    addressProblems,
    unmatchedLines,
  });

/** What an incomplete order waits with. The other gates (client, stock) are no fault in it. */
const INCOMPLETE: readonly ReadinessBlocker[] = ["address_incomplete", "sku_unmapped"];

/** One value over all lines of the order in the outer query. */
const overLines = <T>(value: SQL) =>
  sql<T>`(select ${value} from ${s.orderLines} l
            left join ${s.skus} k on k.id = l.sku_id
           where l.order_id = ${s.orders.id})`;

const itemColumns = {
  id: s.orders.id,
  orgId: s.orders.orgId,
  number: s.orders.number,
  status: s.orders.status,
  blockers: s.orders.readinessBlockers,
  placedAt: s.orders.placedAt,
  client: { id: s.clients.id, code: s.clients.code, name: s.clients.name },
  store: { id: s.stores.id, name: s.stores.name, channel: s.stores.channel },
  // The three details the list shows and nothing else of the address.
  shipToNameEnc: s.orders.shipToNameEnc,
  shipToCompanyEnc: s.orders.shipToCompanyEnc,
  shipToCityEnc: s.orders.shipToCityEnc,
  shipToRegionEnc: s.orders.shipToRegionEnc,
  shipToCountry: s.orders.shipToCountry,
  lineCount: overLines<number>(sql`count(*)::int`),
  unitCount: overLines<number>(sql`coalesce(sum(l.quantity), 0)::int`),
  // `numeric` comes back as text. One line without a weight leaves the order's unknown.
  weightOz: overLines<string | null>(
    sql`case when count(k.weight_oz) = count(*) then sum(l.quantity * k.weight_oz) end`,
  ),
  firstTitle: s.orderLines.title,
  firstQuantity: s.orderLines.quantity,
  sku: { id: s.skus.id, sku: s.skus.sku, imageUrl: s.skus.imageUrl, weightOz: s.skus.weightOz },
};

const items = (tx: Tx) =>
  tx
    .select({ ...itemColumns, at: exactTime(s.orders.placedAt) })
    .from(s.orders)
    .innerJoin(s.clients, eq(s.clients.id, s.orders.clientId))
    .innerJoin(s.stores, eq(s.stores.id, s.orders.storeId))
    // Left, so an order stays in the list even if a later feature removes its first line.
    .leftJoin(s.orderLines, and(eq(s.orderLines.orderId, s.orders.id), eq(s.orderLines.lineNo, 1)))
    .leftJoin(s.skus, eq(s.skus.id, s.orderLines.skuId))
    .$dynamic();
type ItemRow = Awaited<ReturnType<typeof items>>[number];

const toNumber = (v: string | null) => (v === null ? null : Number(v));

const hasAddress = (row: ItemRow): boolean =>
  [row.shipToNameEnc, row.shipToCompanyEnc, row.shipToCityEnc, row.shipToRegionEnc].some(
    (stored) => stored !== null,
  );

/**
 * Why an address could not be read, as a code for the log. The error's own text names the key
 * id, so it is matched here and never passed on.
 */
function causeOf({ message }: DataProtectionError): string {
  if (message.startsWith("unknown key id")) return "UNKNOWN_KEY_ID";
  if (message.startsWith("decryption failed")) return "DECRYPTION_FAILED";
  if (message === "not an encrypted value" || message === "ciphertext too short") {
    return "NOT_ENCRYPTED";
  }
  return "UNREADABLE";
}

/** Address fields the list never reads. */
const NOT_READ = {
  shipToAddress1Enc: null,
  shipToAddress2Enc: null,
  shipToPostalCodeEnc: null,
  shipToEmailEnc: null,
  shipToPhoneEnc: null,
};

/**
 * Orders over HTTP (spec 0016): enter one by hand, and list them. Every query runs in the
 * caller's scope, so row level security decides which orders exist for them. Writes nothing
 * itself: an order comes only from `importOrder`. Logs carry ids, never a customer detail.
 */
@Injectable()
export class OrdersService {
  readonly #log = new Logger("Orders");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(DATA_PROTECTION) private readonly dp: DataProtection,
  ) {}

  /**
   * `POST /orders` (AC-3 to AC-8). Once per key and client: a repeat gets the stored order,
   * whatever its body says now, before any other check. A refusal keeps nothing, not even the
   * key, so a corrected body may use it again.
   */
  async create(
    actor: RequestAuth,
    key: string,
    input: ManualOrderInput,
  ): Promise<OrderCreateResult> {
    const orgId = actor.scope.orgId;
    const { clientId } = input;
    const sourceId = manualSourceId(key);
    const shipTo = Object.fromEntries(
      Object.entries(input.shipTo).filter(([, value]) => value?.trim()),
    );
    const result = await this.db.withScope(actor.scope, async (tx) => {
      // A plain read: from a scope that lists clients, a locking one returns no row.
      const [store] = await tx
        .select({
          id: s.stores.id,
          clientStatus: s.clients.status,
          clientArchivedAt: s.clients.archivedAt,
        })
        .from(s.stores)
        .innerJoin(s.clients, eq(s.clients.id, s.stores.clientId))
        .where(and(eq(s.stores.clientId, clientId), eq(s.stores.channel, "manual")))
        .limit(1);
      if (!store) throw clientNotFound();

      const [existing] = await tx
        .select({ id: s.orders.id })
        .from(s.orders)
        .where(and(eq(s.orders.storeId, store.id), eq(s.orders.sourceId, sourceId)));
      if (existing) return this.#result(tx, actor.role, existing.id, false);

      if (store.clientStatus === "archived" || store.clientArchivedAt !== null) {
        throw clientArchived();
      }
      const products = await this.#products(tx, input);
      const unknown = input.lines.flatMap(({ skuId }, i) =>
        skuId !== undefined && !products.has(skuId) ? [`lines.${i}.skuId`] : [],
      );
      if (unknown.length > 0) throw invalid(unknown);
      const unmatched = (now: typeof products) =>
        input.lines.flatMap(({ skuId }, i) =>
          skuId !== undefined && now.get(skuId)?.status === "active" ? [] : [i],
        );
      const addressProblems = checkAddress(normalizeShipTo({ ...shipTo, country: COUNTRY }));
      const unmatchedLines = unmatched(products);
      if (!input.allowIncomplete && addressProblems.length + unmatchedLines.length > 0) {
        throw incomplete(addressProblems, unmatchedLines);
      }

      const { order, created } = await importOrder(tx, this.dp, {
        storeId: store.id,
        source: "manual",
        sourceId,
        placedAt: new Date(),
        shipTo: { ...shipTo, country: COUNTRY },
        lines: input.lines.map(({ skuId, description, quantity }) => ({
          title: (skuId === undefined ? description : products.get(skuId)?.name) ?? "",
          quantity,
          skuId,
        })),
      }).catch((error: unknown) => {
        throw importAnswer(error);
      });
      // A product can stop being active between the check above and the save.
      const checked = created && !input.allowIncomplete;
      if (checked && order.readinessBlockers.some((b) => INCOMPLETE.includes(b))) {
        throw incomplete(order.addressProblems, unmatched(await this.#products(tx, input)));
      }
      return this.#result(tx, actor.role, order.id, created);
    });
    if (result.created) {
      this.#log.log({ event: "order.created", orgId, clientId, orderId: result.order.id });
    }
    return result;
  }

  /** `GET /orders` (AC-10 to AC-12): one tab, newest placed first, archived clients' too. */
  async list(
    actor: RequestAuth,
    query: {
      tab: OrderTab;
      cursor?: string | undefined;
      limit: number;
      clientId?: string | undefined;
    },
  ): Promise<OrderList> {
    const rows = await this.db.withScope(actor.scope, (tx) =>
      items(tx)
        .where(
          and(
            query.tab === "ready" ? eq(s.orders.status, "READY_TO_SHIP") : undefined,
            query.clientId ? eq(s.orders.clientId, query.clientId) : undefined,
            afterCursor(s.orders.placedAt, s.orders.id, query.cursor),
          ),
        )
        .orderBy(desc(s.orders.placedAt), desc(s.orders.id))
        .limit(query.limit + 1),
    );
    const { page, nextCursor } = toPage(rows, query.limit);
    const shipTos = this.#listedShipTos(page, actor.role);
    return orderListSchema.parse({
      items: page.map((row, i) => this.#toItem(row, shipTos[i]!)),
      nextCursor,
    });
  }

  /** The products the body names that are this client's, by id. */
  async #products(tx: Tx, { clientId, lines }: ManualOrderInput) {
    const ids = lines.flatMap(({ skuId }) => skuId ?? []);
    if (ids.length === 0) return new Map<string, { name: string; status: string }>();
    const rows = await tx
      .select({ id: s.skus.id, name: s.skus.name, status: s.skus.status })
      .from(s.skus)
      .where(and(inArray(s.skus.id, ids), eq(s.skus.clientId, clientId)));
    return new Map(rows.map(({ id, ...product }) => [id, product]));
  }

  /** The answer, parsed inside the transaction: a shape mismatch keeps no order. */
  async #result(tx: Tx, role: Role, orderId: string, created: boolean) {
    const [row] = await items(tx).where(eq(s.orders.id, orderId));
    if (!row) throw new Error("the order is not readable after its import");
    return orderCreateResultSchema.parse({
      order: this.#toItem(row, this.#shipTo(row, role)),
      created,
    });
  }

  /** The three details of the address, as this role may see them. Throws on a damaged one. */
  #shipTo(row: ItemRow, role: Role): OrderListItem["shipTo"] {
    const owner = { orgId: row.orgId, orderId: row.id };
    const full = decryptShipTo(this.dp, owner, { ...row, ...NOT_READ });
    const seen = visibilityFor(role).customer === "masked" ? maskShipTo(full) : full;
    return {
      name: seen.name ?? seen.company ?? null,
      city: seen.city ?? null,
      region: seen.region ?? null,
      unreadable: false,
    };
  }

  /**
   * The same for a page of the list, where one damaged address must not hide every other
   * order: its row is marked (Ayaz, 26 Dec 2026). It is told once per request, in the log and
   * to Sentry, by order id and cause: never a part of the address, of a key, or a key id. When
   * no address of two or more can be read, the keys are wrong and not the rows, and then the
   * list fails: every order saved meanwhile would be written with the wrong key too.
   */
  #listedShipTos(rows: readonly ItemRow[], role: Role): OrderListItem["shipTo"][] {
    const unreadable: { id: string; code: string }[] = [];
    const shipTos = rows.map((row) => {
      try {
        return this.#shipTo(row, role);
      } catch (error) {
        if (!(error instanceof DataProtectionError)) throw error;
        unreadable.push({ id: row.id, code: causeOf(error) });
        return { name: null, city: null, region: null, unreadable: true };
      }
    });
    if (unreadable.length === 0) return shipTos;

    const count = unreadable.length;
    this.#log.error({ event: "order.address_unreadable", count, orders: unreadable });
    const code = [...new Set(unreadable.map((o) => o.code))].join(", ");
    // An order without an address needs no key, so it says nothing about them.
    if (count > 1 && count === rows.filter(hasAddress).length) {
      // Reaches Sentry through the error filter, like every 500.
      throw new Error(`No address on this page could be read (${code}): check the data keys`);
    }
    reportToSentry("orders.address_unreadable", { count, code });
    return shipTos;
  }

  #toItem(row: ItemRow, shipTo: OrderListItem["shipTo"]) {
    const { sku } = row;
    return {
      id: row.id,
      number: row.number,
      status: row.status,
      blockers: row.blockers,
      placedAt: row.placedAt.toISOString(),
      client: row.client,
      store: row.store,
      shipTo,
      lineCount: row.lineCount,
      unitCount: row.unitCount,
      firstLine: {
        title: row.firstTitle ?? "",
        quantity: row.firstQuantity ?? 0,
        sku: sku && { ...sku, weightOz: toNumber(sku.weightOz) },
      },
      weightOz: toNumber(row.weightOz),
    };
  }
}

/** A refusal of `importOrder` as this route answers it; anything else is ours to look at. */
function importAnswer(error: unknown): unknown {
  if (error instanceof ImportInputError) return invalid(error.fields);
  if (!(error instanceof ImportRefusedError)) return error;
  switch (error.code) {
    case "CLIENT_ARCHIVED":
      return clientArchived();
    case "STORE_NOT_ACTIVE":
      return new ApiError(409, "STORE_NOT_ACTIVE", "This client's store takes no orders now");
    case "STORE_NOT_FOUND":
      return clientNotFound();
    case "SOURCE_STORE_MISMATCH":
      return error;
  }
}
