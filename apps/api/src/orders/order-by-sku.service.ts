import { Inject, Injectable } from "@nestjs/common";
import { type Database, schema as s } from "@pns/db";
import { type OrdersBySku, type OrdersBySkuQuery, ordersBySkuSchema } from "@pns/shared";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { RequestAuth } from "../auth/request-auth";
import { DATABASE } from "../infra.module";
import { queueWhere } from "./order-list-query";

/**
 * The By SKU view of the Orders queue (spec 0027): the Ready to ship orders that hold one
 * product only, counted per client and product. It reads the live tables, so it says what the
 * list says, and it changes nothing. Row level security decides which orders there are.
 */
@Injectable()
export class OrdersBySkuService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** One statement, so the groups and the mixed orders are counted at the same moment. */
  async groups(actor: RequestAuth, { limit, ...filter }: OrdersBySkuQuery): Promise<OrdersBySku> {
    const rows = await this.db.withScope(actor.scope, (tx) => {
      /** One row per order. `sku_id` is its one product; null when a line is anything else. */
      const each = tx.$with("each_order").as(
        tx
          .select({
            clientId: s.orders.clientId,
            skuId: sql<string | null>`case
              when count(distinct ${s.orderLines.skuId}) = 1
               and count(${s.orderLines.skuId}) = count(*)
              then (array_agg(${s.orderLines.skuId}))[1] end`.as("one_sku_id"),
            units: sql`sum(${s.orderLines.quantity})`.as("order_units"),
          })
          .from(s.orders)
          // Without the lines an edit took off (spec 0028 AC-4).
          .innerJoin(
            s.orderLines,
            and(eq(s.orderLines.orderId, s.orders.id), isNull(s.orderLines.removedAt)),
          )
          .where(queueWhere(actor.scope, { tab: "ready", ...filter }, new Date()))
          .groupBy(s.orders.id, s.orders.clientId),
      );
      /** One row per client and product, and one without either that holds all mixed orders. */
      const grouped = tx.$with("grouped").as(
        tx
          .select({
            clientId: sql`case when ${each.skuId} is not null then ${each.clientId} end`.as(
              "group_client_id",
            ),
            skuId: sql`${each.skuId}`.as("group_sku_id"),
            orders: sql`count(*)`.as("orders"),
            units: sql`sum(${each.units})`.as("units"),
            single: sql`count(*) filter (where ${each.units} = 1)`.as("single"),
          })
          .from(each)
          .groupBy(sql`1`, sql`2`),
      );
      return (
        tx
          .with(each, grouped)
          .select({
            sku: { id: s.skus.id, sku: s.skus.sku, name: s.skus.name, imageUrl: s.skus.imageUrl },
            client: { id: s.clients.id, code: s.clients.code, name: s.clients.name },
            mixed: sql<boolean>`${grouped.skuId} is null`,
            orders: sql`${grouped.orders}`.mapWith(Number),
            units: sql`${grouped.units}`.mapWith(Number),
            singleUnitOrders: sql`${grouped.single}`.mapWith(Number),
          })
          .from(grouped)
          .leftJoin(
            s.skus,
            and(eq(s.skus.id, grouped.skuId), eq(s.skus.clientId, grouped.clientId)),
          )
          .leftJoin(s.clients, eq(s.clients.id, grouped.clientId))
          // The mixed orders first, so that no limit cuts them off.
          .orderBy(
            sql`${grouped.skuId} is null desc`,
            sql`${grouped.orders} desc`,
            s.skus.sku,
            grouped.skuId,
          )
          .limit(limit + 2)
      );
    });
    const mixedOrders = rows[0]?.mixed ? rows[0].orders : 0;
    const groups = rows.filter(({ mixed }) => !mixed);
    return ordersBySkuSchema.parse({
      groups: groups.slice(0, limit).map(({ mixed: _, ...group }) => ({
        ...group,
        multiUnitOrders: group.orders - group.singleUnitOrders,
      })),
      mixedOrders,
      truncated: groups.length > limit,
    });
  }
}
