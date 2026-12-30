import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type Database,
  type DataProtection,
  ImportInputError,
  importOrder,
  ImportRefusedError,
  latestNotesFor,
  manualSourceId,
  schema as s,
  type Tx,
} from "@pns/db";
import {
  type AddressProblem,
  checkAddress,
  normalizeShipTo,
  ORDER_TAB_STATUSES,
  type ReadinessBlocker,
  type Role,
  visibilityFor,
} from "@pns/domain";
import {
  type ManualOrderInput,
  ORDER_STORES_MAX,
  type OrderCounts,
  orderCountsSchema,
  type OrderCreateResult,
  orderCreateResultSchema,
  type OrderList,
  type OrderListItem,
  orderListSchema,
  type OrderStores,
  orderStoresSchema,
} from "@pns/shared";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { exactTime, toPage } from "../common/cursor";
import { ApiError } from "../common/errors";
import { DATA_PROTECTION, DATABASE } from "../infra.module";
import {
  inScope,
  inTab,
  type QueueFilter,
  queuePage,
  queueWhere,
  searchWhere,
} from "./order-list-query";
import {
  actorsFor,
  audienceOf,
  readShipTo,
  tryShipTo,
  type Unreadable,
  UnreadableReports,
} from "./order-reader";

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

/** One value over all live lines of the order in the outer query. */
const overLines = <T>(value: SQL) =>
  sql<T>`(select ${value} from ${s.orderLines} l
            left join ${s.skus} k on k.id = l.sku_id
           where l.order_id = ${s.orders.id} and l.removed_at is null)`;

interface FirstLine {
  title: string;
  quantity: number;
  sku: { id: string; sku: string; imageUrl: string | null; weightOz: string | null } | null;
}

const itemColumns = {
  id: s.orders.id,
  orgId: s.orders.orgId,
  number: s.orders.number,
  status: s.orders.status,
  orderVersion: s.orders.orderVersion,
  blockers: s.orders.readinessBlockers,
  placedAt: s.orders.placedAt,
  holdReason: s.orders.holdReason,
  heldAt: s.orders.heldAt,
  holder: { name: s.users.name, role: s.users.role },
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
  // The line that came first of those an edit left on the order (spec 0028 AC-4). Read here and
  // not as a join: Postgres then looks for it only in the orders of the page.
  first: sql<FirstLine | null>`(select jsonb_build_object('title', l.title, 'quantity', l.quantity,
      'sku', case when k.id is not null then jsonb_build_object('id', k.id, 'sku', k.sku,
        'imageUrl', k.image_url, 'weightOz', k.weight_oz::text) end)
      from ${s.orderLines} l left join ${s.skus} k on k.id = l.sku_id
     where l.order_id = ${s.orders.id} and l.removed_at is null
     order by l.line_no limit 1)`,
};

const items = (tx: Tx) =>
  tx
    .select({ ...itemColumns, at: exactTime(s.orders.placedAt) })
    .from(s.orders)
    .innerJoin(s.clients, eq(s.clients.id, s.orders.clientId))
    .innerJoin(s.stores, eq(s.stores.id, s.orders.storeId))
    .leftJoin(s.users, eq(s.users.id, s.orders.heldBy))
    .$dynamic();
type ItemRow = Awaited<ReturnType<typeof items>>[number];
type LatestNote =
  Awaited<ReturnType<typeof latestNotesFor>> extends Map<string, infer Note> ? Note : never;

const toNumber = (v: string | null) => (v === null ? null : Number(v));

/** What the list shows of an address: three details, and whether it can be read. */
const listed = (shipTo: ReturnType<typeof tryShipTo>["shipTo"]): OrderListItem["shipTo"] => ({
  name: shipTo.name ?? shipTo.company,
  city: shipTo.city,
  region: shipTo.region,
  unreadable: shipTo.unreadable,
});
const unreadableNotes = (notes: Awaited<ReturnType<typeof latestNotesFor>>): Unreadable[] =>
  [...notes].flatMap(([orderId, { id, unreadable }]) =>
    unreadable ? [{ id, orderId, code: unreadable }] : [],
  );

const hasAddress = (row: ItemRow): boolean =>
  [row.shipToNameEnc, row.shipToCompanyEnc, row.shipToCityEnc, row.shipToRegionEnc].some(
    (stored) => stored !== null,
  );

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
    @Inject(UnreadableReports) private readonly reports: UnreadableReports,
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
      if (existing) return this.#result(tx, actor, existing.id, false);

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
      const addressProblems = checkAddress(
        normalizeShipTo({ ...shipTo, country: COUNTRY }),
        COUNTRY,
      );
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
      return this.#result(tx, actor, order.id, created);
    });
    if (result.created) {
      this.#log.log({ event: "order.created", orgId, clientId, orderId: result.order.id });
    }
    return result;
  }

  /**
   * `GET /orders` and `POST /orders/search` (AC-11, AC-12; spec 0020 AC-1, AC-2, AC-6, AC-12):
   * one tab in its own order, narrowed by the filters and by `searched`. Archived clients'
   * orders too. The words are never logged.
   */
  async list(
    actor: RequestAuth,
    { cursor, limit, ...filter }: QueueFilter & { cursor?: string | undefined; limit: number },
    searched?: string,
  ): Promise<OrderList> {
    const found =
      searched === undefined
        ? undefined
        : searchWhere(this.dp, actor.scope.orgId, searched, {
            customers: visibilityFor(actor.role).customer !== "masked",
          });
    const { after, orderBy } = queuePage(filter.tab, cursor);
    const { page, nextCursor, notes, actorOf } = await this.db.withScope(
      actor.scope,
      async (tx) => {
        const rows = await items(tx)
          .where(and(queueWhere(actor.scope, filter, new Date()), found, after))
          .orderBy(...orderBy)
          .limit(limit + 1);
        const { page, nextCursor } = toPage(rows, limit);
        return {
          page,
          nextCursor,
          notes: await this.#latestNotes(tx, page, actor.role),
          actorOf: await actorsFor(tx, actor),
        };
      },
    );
    const shipTos = this.#listedShipTos(page, actor.role, unreadableNotes(notes));
    return orderListSchema.parse({
      items: page.map((row, i) => this.#toItem(row, shipTos[i]!, notes.get(row.id), actorOf)),
      nextCursor,
    });
  }

  /** `GET /orders/counts` (spec 0020 AC-5): what waits on the two work tabs. */
  async counts(actor: RequestAuth, clientId?: string): Promise<OrderCounts> {
    const counted = (tab: "ready" | "hold") =>
      sql<number>`(count(*) filter (where ${inTab(tab)}))::int`;
    const [row] = await this.db.withScope(actor.scope, (tx) =>
      tx
        .select({ ready: counted("ready"), hold: counted("hold") })
        .from(s.orders)
        .where(
          and(
            inScope(actor.scope),
            inArray(s.orders.status, [...ORDER_TAB_STATUSES.ready, ...ORDER_TAB_STATUSES.hold]),
            clientId ? eq(s.orders.clientId, clientId) : undefined,
          ),
        ),
    );
    return orderCountsSchema.parse(row);
  }

  /**
   * `GET /orders/stores` (spec 0020 AC-8): every store the caller's orders can come from,
   * archived ones and those of archived clients too, because their orders stay in the list.
   */
  async stores(actor: RequestAuth, clientId?: string): Promise<OrderStores> {
    const rows = await this.db.withScope(actor.scope, (tx) =>
      tx
        .select({
          id: s.stores.id,
          name: s.stores.name,
          channel: s.stores.channel,
          status: s.stores.status,
          client: { id: s.clients.id, code: s.clients.code, name: s.clients.name },
        })
        .from(s.stores)
        .innerJoin(s.clients, eq(s.clients.id, s.stores.clientId))
        .where(clientId ? eq(s.stores.clientId, clientId) : undefined)
        .orderBy(s.clients.name, s.clients.code, s.stores.name, s.stores.id)
        .limit(ORDER_STORES_MAX + 1),
    );
    return orderStoresSchema.parse({
      items: rows.slice(0, ORDER_STORES_MAX),
      truncated: rows.length > ORDER_STORES_MAX,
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
  async #result(tx: Tx, actor: RequestAuth, orderId: string, created: boolean) {
    const [row] = await items(tx).where(eq(s.orders.id, orderId));
    if (!row) throw new Error("the order is not readable after its import");
    const notes = await this.#latestNotes(tx, [row], actor.role);
    this.reports.report({ notes: unreadableNotes(notes) });
    return orderCreateResultSchema.parse({
      order: this.#toItem(
        row,
        this.#shipTo(row, actor.role),
        notes.get(row.id),
        await actorsFor(tx, actor),
      ),
      created,
    });
  }

  /** The newest note this role may read, per order (spec 0018 AC-22). */
  async #latestNotes(tx: Tx, rows: readonly ItemRow[], role: Role) {
    const ids = rows.map((row) => row.id);
    return latestNotesFor(tx, this.dp, ids, audienceOf(role));
  }

  /** The three details of the address, as this role may see them. Throws on a damaged one. */
  #shipTo(row: ItemRow, role: Role): OrderListItem["shipTo"] {
    return listed(readShipTo(this.dp, { ...row, ...NOT_READ }, role));
  }

  /**
   * The same for a page of the list, where one damaged address must not hide every other
   * order: its row is marked (Ayaz, 26 Dec 2026). It is told once per request. When no address
   * of two or more can be read, the keys are wrong and not the rows, and then the list fails:
   * every order saved meanwhile would be written with the wrong key too.
   */
  #listedShipTos(
    rows: readonly ItemRow[],
    role: Role,
    /** Those of the same page that can't be read: one request, one report. */
    notes: Unreadable[],
  ): OrderListItem["shipTo"][] {
    const tried = rows.map((row) => tryShipTo(this.dp, { ...row, ...NOT_READ }, role));
    const addresses = tried.flatMap(({ trouble }) => trouble ?? []);
    // An order without an address needs no key, so it says nothing about them.
    const none = addresses.length > 1 && addresses.length === rows.filter(hasAddress).length;
    const codes = this.reports.report({ addresses, notes }, { sentry: !none });
    if (none) {
      // Reaches Sentry through the error filter, like every 500.
      throw new Error(`No address on this page could be read (${codes}): check the data keys`);
    }
    return tried.map(({ shipTo }) => listed(shipTo));
  }

  #toItem(
    row: ItemRow,
    shipTo: OrderListItem["shipTo"],
    note: LatestNote | undefined,
    actorOf: Awaited<ReturnType<typeof actorsFor>>,
  ) {
    const { first, holder } = row;
    const sku = first?.sku ?? null;
    return {
      id: row.id,
      number: row.number,
      status: row.status,
      orderVersion: row.orderVersion,
      blockers: row.blockers,
      placedAt: row.placedAt.toISOString(),
      client: row.client,
      store: row.store,
      shipTo,
      lineCount: row.lineCount,
      unitCount: row.unitCount,
      firstLine: {
        title: first?.title ?? "",
        quantity: first?.quantity ?? 0,
        sku: sku && { ...sku, weightOz: toNumber(sku.weightOz) },
      },
      weightOz: toNumber(row.weightOz),
      latestNote: note ? { ...note, createdAt: note.createdAt.toISOString() } : null,
      hold:
        row.holdReason && row.heldAt
          ? {
              reason: row.holdReason,
              heldAt: row.heldAt.toISOString(),
              // No person is a system hold. A client reads the organization, never a name of staff.
              by: actorOf(holder ? audienceOf(holder.role) : "system", holder?.name ?? null),
            }
          : null,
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
