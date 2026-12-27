import { schema as s, type TenantScope } from "@pns/db";
import { ORDER_TAB_DIRECTIONS, ORDER_TAB_STATUSES } from "@pns/domain";
import type { OrderTab } from "@pns/shared";
import { and, asc, desc, eq, inArray, type SQL } from "drizzle-orm";
import { afterCursor } from "../common/cursor";

/** What narrows a list of orders beside its tab (spec 0020). */
export interface QueueFilter {
  tab: OrderTab;
  clientId?: string | undefined;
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

/** Which orders a list holds, inside the caller's scope. */
export const queueWhere = (scope: TenantScope, filter: QueueFilter): SQL | undefined =>
  and(
    inScope(scope),
    inTab(filter.tab),
    filter.clientId ? eq(s.orders.clientId, filter.clientId) : undefined,
  );

/** The rows after a cursor, and the order they come in: both are the tab's (AC-2). */
export function queuePage(tab: OrderTab, cursor: string | undefined) {
  const direction = ORDER_TAB_DIRECTIONS[tab];
  const by = direction === "asc" ? asc : desc;
  return {
    after: afterCursor(s.orders.placedAt, s.orders.id, cursor, direction),
    orderBy: [by(s.orders.placedAt), by(s.orders.id)],
  };
}
