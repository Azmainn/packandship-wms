import { z } from "zod";

/** What the relay puts in each job it makes from an outbox event (`EventJob` in events.ts). */
const eventJob = z.object({
  eventId: z.uuid(),
  /** The queue the relay sent it to, so a dead letter can name it. */
  queue: z.string(),
  orgId: z.uuid(),
  clientId: z.uuid().nullable(),
  type: z.string(),
  payload: z.record(z.string(), z.unknown()),
});

/**
 * Job names and payload schemas. Every queue a worker listens on is listed here
 * so API, worker and tests agree on names and payloads.
 */
export const jobs = {
  /** Check queue: proves a job can be sent and handled, and the health check looks for it. */
  noop: {
    name: "system.noop",
    payload: z.object({ note: z.string().max(200) }),
  },
  /** Outbox probe consumer (spec 0006): handles `system.noop` events once each. */
  eventProbe: { name: "system.event-probe", payload: eventJob },
  /** Rechecks a client's waiting orders once it is active again (spec 0013 AC-19). */
  ordersRecheckClient: { name: "orders.recheck-client", payload: eventJob },
  /** Daily sweep of expired sessions, verifications, lockouts and rate limit rows (spec 0004). */
  authCleanup: {
    name: "auth.cleanup",
    payload: z.object({}),
  },
  /** Gives one order its stock, or takes it back (spec 0021): from its own events. */
  stockSettleOrder: { name: "stock.settle-order", payload: eventJob },
  /** Fills a product's waiting orders, or takes units back when the shelf falls short. */
  stockSettleSku: { name: "stock.settle-sku", payload: eventJob },
  /** Every 5 minutes: orders still waiting for a stock answer (spec 0021 AC-18). */
  stockSweepPending: {
    name: "stock.sweep-pending",
    payload: z.object({}),
  },
  /** Once a day: orders that disagree with their rows, then every order in Awaiting stock. */
  stockSweepNightly: {
    name: "stock.sweep-nightly",
    payload: z.object({}),
  },
  /** Nightly check of the balances (spec 0017 AC-17) and the reservations (spec 0021 AC-19). */
  stockCheckLedger: {
    name: "stock.check-ledger",
    payload: z.object({}),
  },
  /** Reads a store's variants and matches them to products (spec 0022 AC-12). */
  channelsRefreshProducts: { name: "channels.refresh-products", payload: eventJob },
  /** Gives a product matched by hand to the open orders of its store (spec 0022 AC-13). */
  channelsApplyMapping: { name: "channels.apply-mapping", payload: eventJob },
  /** Brings in a store's open orders from a day on (spec 0022 AC-15). */
  channelsBackfillOrders: { name: "channels.backfill-orders", payload: eventJob },
  /** Does what one message of a store asks for (spec 0026 AC-3). */
  channelsProcessWebhook: { name: "channels.process-webhook", payload: eventJob },
  /** Takes over what changed in one store since the last time (spec 0026 AC-10). */
  channelsSyncStore: { name: "channels.sync-store", payload: eventJob },
  /** Every 15 minutes: starts a sync of every connected store (spec 0026 AC-10). */
  channelsPollStores: {
    name: "channels.poll-stores",
    payload: z.object({}),
  },
  /** Once a day: empties messages received over 30 days ago (spec 0026 AC-16). */
  channelsPurgePayloads: {
    name: "channels.purge-payloads",
    payload: z.object({}),
  },
  /** Once a day: store tokens that would end within 30 days (spec 0022 AC-10). */
  channelsRenewTokens: {
    name: "channels.renew-tokens",
    payload: z.object({}),
  },
  /** Makes the orders of a started file (spec 0025 AC-6). */
  ordersImportFile: { name: "orders.import-file", payload: eventJob },
  /** Once a day: empties the rows of files uploaded over 30 days ago (spec 0025 AC-9). */
  importsPurge: {
    name: "imports.purge",
    payload: z.object({}),
  },
} as const;

/**
 * The only way app code talks to the job queue (ADR 0003). pg-boss sits behind
 * it today; BullMQ could return behind the same port.
 */
export interface JobQueue {
  send<J extends (typeof jobs)[keyof typeof jobs]>(
    job: J,
    payload: z.infer<J["payload"]>,
  ): Promise<string | null>;
  // No dedupe option here. The outbox relay gives each event's job a fixed id, and
  // consumers dedupe through processed_events (spec 0006).
  /** True when the queue backend is reachable and started. */
  isHealthy(): Promise<boolean>;
}
