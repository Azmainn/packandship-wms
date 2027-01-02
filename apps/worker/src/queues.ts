import { jobs } from "@pns/shared";

/** pg-boss lives in this schema; migration 0001 grants the app and relay roles on it. */
export const PGBOSS_SCHEMA = "pgboss";

/**
 * Queue settings live next to the handlers. `pnpm db:migrate` creates every queue
 * listed here as the migrator; the app only checks they exist (spec 0003).
 */
export const DEAD_LETTER_QUEUE = "system.dead-letter";

/** What every queue shares; completed jobs are kept 7 days (spec 0001). */
const options = {
  retryLimit: 3,
  retryDelay: 5,
  retryBackoff: true,
  deadLetter: DEAD_LETTER_QUEUE,
  deleteAfterSeconds: 7 * 24 * 3600,
} as const;

/**
 * For a queue that orders wait for and that is safe to repeat: it outlasts a short outage. The
 * pause doubles from 5 seconds to at most 15 minutes, together at least 80 minutes.
 */
const patient = { ...options, retryLimit: 12, retryDelayMax: 15 * 60 } as const;

export const queueDefinitions = [
  { name: jobs.noop.name, options },
  { name: jobs.eventProbe.name, options },
  { name: jobs.ordersRecheckClient.name, options: patient },
  { name: jobs.stockSettleOrder.name, options: patient },
  { name: jobs.stockSettleSku.name, options: patient },
  { name: jobs.channelsRefreshProducts.name, options: patient },
  { name: jobs.channelsApplyMapping.name, options: patient },
  { name: jobs.channelsBackfillOrders.name, options: patient },
  { name: jobs.channelsRenewTokens.name, options: { ...options, retryLimit: 2, retryDelay: 60 } },
  // Spec 0026 AC-9: five more tries, over about a quarter of an hour. The poll covers the rest.
  {
    name: jobs.channelsProcessWebhook.name,
    options: { ...options, retryLimit: 5, retryDelay: 30 },
  },
  // Over well before the next round: until then the run keeps another one from starting.
  { name: jobs.channelsSyncStore.name, options: { ...options, retryLimit: 3, retryDelay: 30 } },
  { name: jobs.channelsPollStores.name, options: { ...options, retryLimit: 1, retryDelay: 60 } },
  { name: jobs.channelsPurgePayloads.name, options: { ...options, retryLimit: 2, retryDelay: 60 } },
  // The next run of a sweep does what this one did not.
  { name: jobs.stockSweepPending.name, options: { ...options, retryLimit: 1, retryDelay: 60 } },
  { name: jobs.stockSweepNightly.name, options: { ...options, retryLimit: 1, retryDelay: 60 } },
  { name: jobs.authCleanup.name, options: { ...options, retryLimit: 2, retryDelay: 60 } },
  { name: jobs.stockCheckLedger.name, options: { ...options, retryLimit: 2, retryDelay: 60 } },
  { name: jobs.ordersImportFile.name, options: patient },
  { name: jobs.importsPurge.name, options: { ...options, retryLimit: 2, retryDelay: 60 } },
] as const;

/**
 * Cron schedules, in UTC, created by `pnpm db:migrate`: the auth cleanup (spec 0004), the stock
 * check (spec 0017), the two stock sweeps (spec 0021) and the store tokens (spec 0022). The nightly sweep runs half an hour
 * before the check, so the check reports only what did not heal by itself.
 */
export const scheduleDefinitions = [
  { name: jobs.authCleanup.name, cron: "17 8 * * *" },
  { name: jobs.stockSweepPending.name, cron: "*/5 * * * *" },
  { name: jobs.stockSweepNightly.name, cron: "7 8 * * *" },
  { name: jobs.stockCheckLedger.name, cron: "37 8 * * *" },
  { name: jobs.channelsRenewTokens.name, cron: "47 8 * * *" },
  // Spec 0025: the order files whose 30 days are over.
  { name: jobs.importsPurge.name, cron: "57 8 * * *" },
  // Spec 0026: what changed in every store, and the messages whose 30 days are over.
  { name: jobs.channelsPollStores.name, cron: "*/15 * * * *" },
  { name: jobs.channelsPurgePayloads.name, cron: "7 9 * * *" },
] as const;
