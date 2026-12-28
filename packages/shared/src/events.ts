import { ORDER_SOURCES, SKU_CHANGED_FIELDS } from "@pns/domain/browser";
import { z } from "zod";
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
  /** Once per new order (spec 0013 AC-18). Feature 18 will answer with stock. */
  "order.imported": {
    payload: z.strictObject({
      orderId: z.uuid(),
      storeId: z.uuid(),
      source: z.enum(ORDER_SOURCES),
    }),
    routes: [],
  },
  /** The order wants stock and must ask again (spec 0013 AC-18). Feature 18 will answer. */
  "order.stock_needed": {
    payload: z.strictObject({ orderId: z.uuid() }),
    routes: [],
  },
  /** Once per cancel (spec 0013 AC-18). Feature 18 will give its stock back. */
  "order.cancelled": {
    payload: z.strictObject({ orderId: z.uuid() }),
    routes: [],
  },
  /** A product was created (spec 0014 AC-1). No consumer yet. */
  "sku.created": {
    payload: z.strictObject({ skuId: z.uuid() }),
    routes: [],
  },
  /** A product changed (spec 0014 AC-8): which fields, never their values. No consumer yet. */
  "sku.updated": {
    payload: z.strictObject({
      skuId: z.uuid(),
      changedFields: z.array(z.enum(SKU_CHANGED_FIELDS)),
    }),
    routes: [],
  },
  /**
   * Units an order held went back and were not taken again (spec 0021): once per product. A
   * waiting order may take them.
   */
  "stock.released": {
    payload: z.strictObject({ skuId: z.uuid() }),
    routes: [],
  },
  /** A product's stock went in or out (spec 0017 AC-16). Feature 18 will listen. */
  "stock.changed": {
    payload: z.strictObject({ skuId: z.uuid() }),
    routes: [],
  },
} as const satisfies Record<string, { payload: z.ZodObject; routes: readonly string[] }>;

export type EventType = keyof typeof events;
export type EventPayload<T extends EventType> = z.infer<(typeof events)[T]["payload"]>;

export const isEventType = (value: unknown): value is EventType =>
  typeof value === "string" && Object.hasOwn(events, value);

/** What the relay puts in each job, so a consumer knows the event and its tenant. */
export type EventJob = z.infer<typeof jobs.eventProbe.payload>;
