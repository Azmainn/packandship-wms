import { ORDER_PARTS, ORDER_SOURCES, SKU_CHANGED_FIELDS } from "@pns/domain/browser";
import { z } from "zod";
import { STORE_SYNC_KINDS } from "./channels";
import { CLIENT_STATUSES, STORE_CHANNELS, STORE_STATUSES } from "./clients";
import { jobs } from "./jobs";

/**
 * Every outbox event type, its payload and the queues the relay sends it to (spec 0006
 * AC-7, AC-8). Payloads carry ids and enums only, never personal data. Each
 * feature adds its own events.
 */
export const events = {
  /** End to end probe: routed to the `system.event-probe` queue. */
  "system.noop": {
    payload: z.strictObject({ note: z.string().max(200) }),
    routes: [jobs.eventProbe.name],
  },
  /** A client was created (spec 0009 AC-1). No consumer yet: the relay marks it sent. */
  "client.created": {
    payload: z.strictObject({ clientId: z.uuid() }),
    routes: [],
  },
  /** A client's status changed (spec 0015). Its waiting orders are rechecked (spec 0013). */
  "client.status_changed": {
    payload: z.strictObject({
      clientId: z.uuid(),
      from: z.enum(CLIENT_STATUSES),
      to: z.enum(CLIENT_STATUSES),
    }),
    routes: [jobs.ordersRecheckClient.name],
  },
  /** A client got a store (spec 0015 AC-10). Features 23 and 24 will listen. */
  "store.created": {
    payload: z.strictObject({ storeId: z.uuid(), channel: z.enum(STORE_CHANNELS) }),
    routes: [],
  },
  /** A store's status changed (spec 0015 AC-11). Features 23 and 24 will listen. */
  "store.status_changed": {
    payload: z.strictObject({
      storeId: z.uuid(),
      from: z.enum(STORE_STATUSES),
      to: z.enum(STORE_STATUSES),
    }),
    routes: [],
  },
  /** Someone connected a store or asked for its products again (spec 0022 AC-12). */
  "store.products_requested": {
    payload: z.strictObject({ storeId: z.uuid(), runId: z.uuid() }),
    routes: [jobs.channelsRefreshProducts.name],
  },
  /** An admin asked for a store's open orders from a day on (spec 0022 AC-14). */
  "store.backfill_requested": {
    payload: z.strictObject({ storeId: z.uuid(), runId: z.uuid() }),
    routes: [jobs.channelsBackfillOrders.name],
  },
  /** A store's signed message is in the inbox (spec 0026 AC-2), by our id for it. */
  "webhook.received": {
    payload: z.strictObject({ storeId: z.uuid(), inboxId: z.uuid() }),
    routes: [jobs.channelsProcessWebhook.name],
  },
  /** The poll or a person asked what changed in a store (spec 0026 AC-10, AC-13). */
  "store.sync_requested": {
    payload: z.strictObject({
      storeId: z.uuid(),
      runId: z.uuid(),
      kind: z.enum(STORE_SYNC_KINDS),
    }),
    routes: [jobs.channelsSyncStore.name],
  },
  /** A store's variant was matched to a product by hand (spec 0022 AC-13). */
  "sku_mapping.matched": {
    payload: z.strictObject({ mappingId: z.uuid(), storeId: z.uuid(), skuId: z.uuid() }),
    routes: [jobs.channelsApplyMapping.name],
  },
  /** Once per new order (spec 0013 AC-18). The stock module answers it (spec 0021). */
  "order.imported": {
    payload: z.strictObject({
      orderId: z.uuid(),
      storeId: z.uuid(),
      source: z.enum(ORDER_SOURCES),
    }),
    routes: [jobs.stockSettleOrder.name],
  },
  /** The order's stock must be looked at again (spec 0013 AC-18, spec 0021 AC-13). */
  "order.stock_needed": {
    payload: z.strictObject({ orderId: z.uuid() }),
    routes: [jobs.stockSettleOrder.name],
  },
  /**
   * Once per edit of an order's address or items (spec 0028 AC-5), with the version it made. No
   * consumer yet: Phase 2 drops the quotes of an edited order.
   */
  "order.edited": {
    payload: z.strictObject({
      orderId: z.uuid(),
      version: z.number().int().min(1),
      changedParts: z.array(z.enum(ORDER_PARTS)).min(1),
    }),
    routes: [],
  },
  /** Once per cancel (spec 0013 AC-18). Its stock goes back (spec 0021 AC-11). */
  "order.cancelled": {
    payload: z.strictObject({ orderId: z.uuid() }),
    routes: [jobs.stockSettleOrder.name],
  },
  /** A product was created (spec 0014 AC-1). No consumer yet. */
  "sku.created": {
    payload: z.strictObject({ skuId: z.uuid() }),
    routes: [],
  },
  /**
   * A product changed (spec 0014 AC-8): which fields, never their values. The
   * stock module looks at `safety_stock` (spec 0021 AC-14).
   */
  "sku.updated": {
    payload: z.strictObject({
      skuId: z.uuid(),
      changedFields: z.array(z.enum(SKU_CHANGED_FIELDS)),
    }),
    routes: [jobs.stockSettleSku.name],
  },
  /**
   * Units an order held went back and were not taken again (spec 0021): once per product. A
   * waiting order may take them.
   */
  "stock.released": {
    payload: z.strictObject({ skuId: z.uuid() }),
    routes: [jobs.stockSettleSku.name],
  },
  /** A product's stock went in or out (spec 0017 AC-16). Its orders follow (spec 0021). */
  "stock.changed": {
    payload: z.strictObject({ skuId: z.uuid() }),
    routes: [jobs.stockSettleSku.name],
  },
  /** Someone started the import of an order file (spec 0025 AC-6). */
  "import.started": {
    payload: z.strictObject({ importId: z.uuid() }),
    routes: [jobs.ordersImportFile.name],
  },
} as const satisfies Record<string, { payload: z.ZodObject; routes: readonly string[] }>;

export type EventType = keyof typeof events;
export type EventPayload<T extends EventType> = z.infer<(typeof events)[T]["payload"]>;

export const isEventType = (value: unknown): value is EventType =>
  typeof value === "string" && Object.hasOwn(events, value);

/** What the relay puts in each job, so a consumer knows the event and its tenant. */
export type EventJob = z.infer<typeof jobs.eventProbe.payload>;
