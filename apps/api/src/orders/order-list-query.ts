import { customerSearchKeys, type DataProtection, schema as s, type TenantScope } from "@pns/db";
import {
  ORDER_TAB_DIRECTIONS,
  ORDER_TAB_STATUSES,
  ORDER_TIME_RANGES,
  orderNumberCandidates,
  READINESS_BLOCKERS,
  type OrderStatus,
  type OrderTimeRange,
  type ReadinessBlocker,
} from "@pns/domain";
import type { OrderTab } from "@pns/shared";
import { and, asc, desc, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import { afterCursor } from "../common/cursor";
import { ApiError } from "../common/errors";

/** What narrows a list of orders beside its tab (spec 0020 AC-6), all of it together. */
export interface QueueFilter {
  tab: OrderTab;
  clientId?: string | undefined;
  storeId?: string | undefined;
  range?: OrderTimeRange | undefined;
  /** Only with the tab that holds every status. */
  status?: readonly OrderStatus[] | undefined;
  skuId?: string | undefined;
  /** Only with `skuId`: no line of the order is anything else (spec 0027 AC-4). */
  onlySku?: true | undefined;
  /** Only with the tab that holds every status. */
  reason?: ReadinessBlocker | undefined;
}

/** The statuses of a tab. `all` adds no condition, because it is every status there is. */
export const inTab = (tab: OrderTab): SQL | undefined => {
  if (tab === "all") return undefined;
  const statuses = ORDER_TAB_STATUSES[tab];
  return statuses.length === 1
    ? eq(s.orders.status, statuses[0])
    : inArray(s.orders.status, [...statuses]);
};

/**
 * The caller's clients as a plain condition, so the planner can use the client index (AC-21).
 * Only for speed: row level security decides what is visible, with or without it.
 */
export const inScope = ({ clientIds }: TenantScope): SQL | undefined =>
  clientIds === "all" ? undefined : inArray(s.orders.clientId, [...clientIds]);

/** The clock of a day when the org has no default warehouse. */
const FALLBACK_ZONE = "America/New_York";

/**
 * When a range starts (AC-7): 00:00 of the first day of the current day, week (Monday), month
 * or quarter, on the clock of the org's default warehouse. Postgres does the calendar, clock
 * changes too; `now` is a parameter, so a test can stand at any moment. Row level security
 * leaves only the caller's own org's warehouses.
 */
export const rangeStart = (range: OrderTimeRange, now: Date): SQL<string> => sql<string>`(
  select date_trunc(${ORDER_TIME_RANGES[range]}, ${now.toISOString()}::timestamptz at time zone z.zone)
           at time zone z.zone
    from (select coalesce(
            (select w.timezone from ${s.warehouses} w where w.is_default),
            ${FALLBACK_ZONE}) as zone) z)`;

/**
 * The orders that wait for a gate (spec 0022 AC-6). The reason is written into the query, not
 * sent as a value: Postgres uses `orders_outside_area_idx` only for the very words of its
 * condition. Safe, because it is one of our own constants, whatever the caller sent.
 */
const waitsFor = (reason: ReadinessBlocker): SQL => {
  const known = READINESS_BLOCKERS.find((blocker) => blocker === reason);
  if (!known) throw new Error("not a readiness blocker");
  return sql`${sql.raw(`'${known}'`)} = any (${s.orders.readinessBlockers})`;
};

/** Which orders a list holds, inside the caller's scope. */
export const queueWhere = (
  scope: TenantScope,
  { tab, clientId, storeId, range, status, skuId, onlySku, reason }: QueueFilter,
  now: Date,
): SQL | undefined =>
  and(
    inScope(scope),
    inTab(tab),
    clientId ? eq(s.orders.clientId, clientId) : undefined,
    storeId ? eq(s.orders.storeId, storeId) : undefined,
    range ? sql`${s.orders.placedAt} >= ${rangeStart(range, now)}` : undefined,
    status ? inArray(s.orders.status, [...status]) : undefined,
    skuId
      ? sql`exists (select 1 from ${s.orderLines} l
                     where l.order_id = ${s.orders.id} and l.sku_id = ${skuId}
                       and l.removed_at is null)`
      : undefined,
    // A line without a product is something else too.
    skuId && onlySku
      ? sql`not exists (select 1 from ${s.orderLines} l
                         where l.order_id = ${s.orders.id} and l.sku_id is distinct from ${skuId}
                           and l.removed_at is null)`
      : undefined,
    reason ? waitsFor(reason) : undefined,
  );

/**
 * The orders a search text finds (AC-11), by any kind it may be. `customers` is false for a
 * role that sees customer details masked: then only the order number is tried, so that a
 * search can never confirm what the role may not read (AC-13).
 */
export function searchWhere(
  dp: DataProtection,
  orgId: string,
  text: string,
  { customers }: { customers: boolean },
): SQL | undefined {
  const byNumber = inArray(s.orders.number, orderNumberCandidates(text));
  if (!customers) return byNumber;
  const { email, phone, postalCode, city, nameWords } = customerSearchKeys(dp, orgId, text);
  // A text read as words always has a city key. No word keys beside it: there were too many.
  if (city !== null && nameWords.length === 0) {
    throw new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
      issues: [{ path: "text", code: "too_many_words" }],
    });
  }
  return or(
    byNumber,
    email === null ? undefined : eq(s.orders.shipToEmailBidx, email),
    phone === null ? undefined : eq(s.orders.shipToPhoneBidx, phone),
    postalCode === null ? undefined : eq(s.orders.shipToPostalCodeBidx, postalCode),
    city === null ? undefined : eq(s.orders.shipToCityBidx, city),
    // Through the function, because row level security keeps `@>` from using its index.
    nameWords.length === 0
      ? undefined
      : sql`${s.orders.id} = any (array(
          select app.orders_by_name_words(array[${sql.join(
            nameWords.map((word) => sql`${word}`),
            sql`, `,
          )}]::text[])))`,
  );
}

/** The rows after a cursor, and the order they come in: both are the tab's (AC-2). */
export function queuePage(tab: OrderTab, cursor: string | undefined) {
  const direction = ORDER_TAB_DIRECTIONS[tab];
  const by = direction === "asc" ? asc : desc;
  return {
    after: afterCursor(s.orders.placedAt, s.orders.id, cursor, direction),
    orderBy: [by(s.orders.placedAt), by(s.orders.id)],
  };
}
